'use strict';

// Runs one verification command and kills what it started: its process group, every process carrying its token, every
// process still holding its output, every live descendant, and every descendant the supervisor has seen since the command
// started, even after its parent exited and it was reparented. What survives is a descendant that leaves the group, carries
// no readable token (a cleared environment, or on macOS a protected system binary such as `sh`), holds neither output
// stream, and whose parent exits before the supervisor's next look at the process table (every 250 ms). Closing that gap
// would take containment Node cannot set up unprivileged: a child subreaper (`prctl`, which Node does not expose), a PID
// namespace or a delegated cgroup; macOS has no equivalent at all. The review stays bounded in every case: it returns within
// the limit, or the limit plus 30 s if the supervisor hangs.
//
// `supervised` starts this file as a child of the review. The child (the supervisor) starts the command as the leader of a
// new process group and marks the command's environment with a token of its own, so that descendants which leave the group
// (`setsid`, `setpgid`, a daemonizing test server) can still be found. It also reads the process table every 250 ms and
// remembers every descendant of the command by pid and start time, so one that loses its parent stays known (and a later
// process that reuses its pid is never mistaken for it). The command writes into channels that only the supervisor reads,
// and the supervisor copies them to the review: a descendant that keeps them open can delay the supervisor, never the review,
// and the supervisor's limit still applies. On Linux the channels are FIFOs the supervisor makes, so a process holding one is
// found by the FIFO's identity in /proc; elsewhere they are Node's pipes, whose holders `lsof` finds by their far end.
//
// The command is over when it has exited and its output has closed. Then, or when the time is up, or when the review that
// started it is gone, the supervisor kills all of the above. Signals a cancelled run sends are forwarded to the group and
// followed by SIGKILL after a short grace. A detached watchdog, outside both the review's process group and the command's,
// does the same kill if the supervisor itself dies without finishing, for example when the review's whole group is SIGKILLed;
// the supervisor tells it every descendant it has seen and the identity of the FIFOs. What the supervisor cannot say on the
// copied streams, an error that kept the command from starting or the timeout, it writes as JSON on descriptor 3, after the
// kill.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const crypto = require('node:crypto');

const FORWARDED = ['SIGINT', 'SIGTERM', 'SIGHUP'];
const REPORT = 3;
const MARK = 'CLOUSEAU_VERIFICATION_RUN';
// After a forwarded signal, how long the command has to end before its group is killed.
const KILL_GRACE_MS = 5000;
// How often the supervisor checks that the review that started it is still its parent.
const PARENT_POLL_MS = 500;
// How often the supervisor records the command's live descendants.
const TRACK_MS = 250;
// The review's own bound on the supervisor, beyond the command's limit, should the supervisor itself hang.
const BACKSTOP_SECONDS = 30;
const SWEEP_PASSES = 3;
const {O_RDONLY, O_WRONLY, O_NONBLOCK} = fs.constants;

// Sends `signal` to the whole process group led by `pid`; a group that has already exited has nothing left to signal.
function signalGroup(pid, signal, kill = process.kill) {
  try {kill(-pid, signal);} catch {/* the group is already gone */}
}

// Every live process as {pid, ppid, start, marked}. `start` is its start time, which tells it from a later process that
// reuses its pid. `marked` says its environment carries `token`; with no token the environment is not read. Linux exposes
// each process's parent, start time and environment in /proc; other systems list them with `ps -E`, which shows the
// environment of the user's own processes except the system's protected binaries (on macOS, /bin/sleep for example).
function processes(token, {platform = process.platform, readdir = fs.readdirSync, readFile = fs.readFileSync, run = cp.spawnSync} = {}) {
  if (platform === 'linux') {
    return readdir('/proc').filter(name => /^\d+$/.test(name)).flatMap(name => {
      try {
        const stat = readFile(`/proc/${name}/stat`, 'latin1');
        const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
        return [{pid: Number(name), ppid: Number(fields[1]), start: fields[19],
          marked: Boolean(token) && readFile(`/proc/${name}/environ`, 'latin1').includes(token)}];
      } catch {return [];}
    });
  }
  const listing = run('/bin/ps', ['-axww', ...token ? ['-E'] : [], '-o', 'pid=,ppid=,lstart=,command='],
    {encoding: 'latin1', maxBuffer: 256 * 1024 * 1024, env: {...process.env, LC_ALL: 'C'}});
  return String(listing.stdout || '').split('\n').flatMap(line => {
    const fields = /^\s*(\d+)\s+(\d+)\s+(\S+ \S+ +\d+ [\d:]+ \d+)(.*)$/.exec(line);
    return fields ? [{pid: Number(fields[1]), ppid: Number(fields[2]), start: fields[3], marked: Boolean(token) && fields[4].includes(token)}] : [];
  });
}

// Adds to `known` (pid to start time) `root` and every live process whose parent is in `known` as that same process, and
// returns the entries it added. Run while the command runs, it keeps a descendant known after its parent exits.
function track(root, known, deps) {
  const table = processes(null, deps);
  const starts = new Map(table.map(entry => [entry.pid, entry.start]));
  const added = [];
  for (let size = -1; size !== known.size;) {
    size = known.size;
    for (const entry of table) {
      if (known.has(entry.pid) || entry.pid === process.pid) continue;
      if (entry.pid === root || (known.has(entry.ppid) && known.get(entry.ppid) === starts.get(entry.ppid))) {
        known.set(entry.pid, entry.start);
        added.push(entry);
      }
    }
  }
  return added;
}

// The pids of processes that carry `token`, that are still the process `known` recorded under their pid, or that descend
// from one of those or from `roots` (followed through parents that are still alive). Never the caller.
function related(token, roots, {known = new Map(), ...deps} = {}) {
  const table = processes(token, deps);
  const found = new Set(table.filter(entry => entry.marked || known.get(entry.pid) === entry.start).map(entry => entry.pid).concat(roots));
  for (let size = -1; size !== found.size;) {
    size = found.size;
    for (const entry of table) if (found.has(entry.ppid)) found.add(entry.pid);
  }
  return [...found].filter(pid => pid !== process.pid);
}

// The pids of other processes holding the far end of this process's descriptors `fds` (Node's pipes for the command's
// output, which are socket pairs), found with lsof. Linux has no lsof to rely on; there the channels are FIFOs (`fifo`).
function holders(fds, {platform = process.platform, run = cp.spawnSync} = {}) {
  if (platform === 'linux') return [];
  const listing = run('/usr/sbin/lsof', ['-n', '-P', '-w', '-F', 'pfdn'], {encoding: 'latin1', maxBuffer: 256 * 1024 * 1024});
  const files = [];
  let pid = null;
  for (const line of String(listing.stdout || '').split('\n')) {
    const [field, value] = [line[0], line.slice(1)];
    if (field === 'p') pid = Number(value);
    else if (field === 'f') files.push({pid, fd: value});
    else if (files.length && (field === 'd' || field === 'n')) files.at(-1)[field] = value;
  }
  const own = new Set(fds.map(String));
  const peers = new Set(files.filter(file => file.pid === process.pid && own.has(file.fd) && file.n?.startsWith('->')).map(file => file.n.slice(2)));
  return [...new Set(files.filter(file => file.pid !== process.pid && peers.has(file.d)).map(file => file.pid))];
}

// The pids of other processes with a descriptor open on one of the files `ids` ("device:inode"), from /proc.
function fifoHolders(ids, {readdir = fs.readdirSync, stat = fs.statSync} = {}) {
  const wanted = new Set(ids);
  const holds = (pid, fd) => {
    try {
      const {dev, ino} = stat(`/proc/${pid}/fd/${fd}`);
      return wanted.has(`${dev}:${ino}`);
    } catch {return false;}
  };
  let names;
  try {names = readdir('/proc');} catch {return [];}
  return names.filter(name => /^\d+$/.test(name) && Number(name) !== process.pid).filter(pid => {
    try {return readdir(`/proc/${pid}/fd`).some(fd => holds(pid, fd));} catch {return false;}
  }).map(Number);
}

// A FIFO in a private directory that is removed at once: a write end for the command, a blocking read end for the
// supervisor, and the FIFO's identity. Opening the read end first without blocking lets the write end open, which then lets
// the blocking read end open.
function fifo({directory = os.tmpdir(), run = cp.spawnSync} = {}) {
  const parent = fs.mkdtempSync(path.join(directory, 'clouseau-output-'));
  try {
    const file = path.join(parent, 'fifo');
    if (run('mkfifo', ['-m', '600', file], {stdio: 'ignore'}).status !== 0) throw new Error('mkfifo is unavailable');
    const probe = fs.openSync(file, O_RDONLY | O_NONBLOCK);
    try {
      const write = fs.openSync(file, O_WRONLY);
      const read = fs.openSync(file, O_RDONLY);
      const {dev, ino} = fs.fstatSync(read);
      return {read, write, id: `${dev}:${ino}`};
    } finally {fs.closeSync(probe);}
  } finally {fs.rmSync(parent, {recursive: true, force: true});}
}

// The command's stdout and stderr: `stdio` for the spawn, `streams(child)` to read them once it started, `ids` for the
// watchdog, and `holders(child)` for the sweep. FIFOs on Linux; Node's pipes elsewhere, or when a FIFO cannot be made.
function channels({platform = process.platform, make = fifo} = {}) {
  if (platform === 'linux') {
    const ends = [];
    try {
      while (ends.length < 2) ends.push(make());
      return {
        stdio: ['inherit', ends[0].write, ends[1].write],
        ids: ends.map(end => end.id),
        streams: () => ends.map(end => {
          fs.closeSync(end.write);
          return fs.createReadStream(null, {fd: end.read});
        }),
        holders: () => fifoHolders(ends.map(end => end.id)),
      };
    } catch {
      for (const end of ends) for (const fd of [end.read, end.write]) fs.closeSync(fd);
    }
  }
  return {
    stdio: ['inherit', 'pipe', 'pipe'],
    ids: [],
    streams: child => [child.stdout, child.stderr],
    holders: child => holders([child.stdout._handle?.fd, child.stderr._handle?.fd].filter(Number.isInteger)),
  };
}

// Kills the process group led by `pgid`, every process that `find` relates to it (see `related`), and every process
// `holding` names, repeating while new ones appear. The table is read before the first kill, while the leader's
// descendants still have it as their parent.
function sweep(pgid, token, {holding = () => [], known = new Map(), kill = process.kill, find = related} = {}) {
  for (let pass = 0; pass < SWEEP_PASSES; pass++) {
    const pids = [...new Set(find(token, [pgid], {known}).concat(holding()))];
    signalGroup(pgid, 'SIGKILL', kill);
    for (const pid of pids) try {kill(pid, 'SIGKILL');} catch {/* already gone */}
    if (!pids.some(pid => pid !== pgid)) return;
  }
}

// Writes all of `chunk`, or drops it when the review no longer reads.
function copy(fd, chunk) {
  try {
    for (let offset = 0; offset < chunk.length;) offset += fs.writeSync(fd, chunk, offset);
  } catch {/* the review stopped reading; the command still runs to its end or its limit */}
}

function supervise([seconds, program, ...args]) {
  const report = error => {
    try {fs.writeSync(REPORT, JSON.stringify({code: error.code, message: error.message}));} catch {/* nobody reads the report */}
  };
  const token = crypto.randomBytes(16).toString('hex');
  const env = {...process.env, [MARK]: [process.env[MARK], token].filter(Boolean).join(',')};
  const parent = process.ppid;
  const io = channels();
  const child = cp.spawn(program, args, {detached: true, stdio: io.stdio, env});
  child.on('error', error => {report(error); process.exit(127);});
  if (!child.pid) return;
  // Signals are forwarded from the moment the command exists, before the first (slow) read of the process table.
  let grace = null;
  for (const signal of FORWARDED) {
    process.on(signal, () => {
      signalGroup(child.pid, signal);
      grace ??= setTimeout(() => stop(), KILL_GRACE_MS);
    });
  }
  const watchdog = cp.spawn(process.execPath, [__filename, 'watch', String(child.pid), token, ...io.ids], {detached: true, stdio: ['pipe', 'ignore', 'ignore']});
  watchdog.stdin.on('error', () => {/* the watchdog is gone; the supervisor still kills on every path */});
  watchdog.unref();
  const streams = io.streams(child);
  streams[0].on('data', chunk => copy(1, chunk));
  streams[1].on('data', chunk => copy(2, chunk));
  const known = new Map();
  const follow = () => {for (const {pid, start} of track(child.pid, known)) watchdog.stdin.write(`${pid} ${start}\n`);};
  follow();
  const tracking = setInterval(follow, TRACK_MS);
  const stop = () => {
    follow();
    sweep(child.pid, token, {known, holding: () => io.holders(child)});
    for (const stream of streams) stream.destroy();
  };
  const orphaned = setInterval(() => {if (process.ppid !== parent) stop();}, PARENT_POLL_MS);
  const timer = setTimeout(() => {
    stop();
    report(Object.assign(new Error(`timed out after ${seconds} s`), {code: 'ETIMEDOUT'}));
  }, Number(seconds) * 1000);
  // The command is over when it has exited and both streams have closed.
  let open = streams.length + 1;
  let outcome;
  const over = () => {
    if (--open) return;
    clearTimeout(timer);
    clearTimeout(grace);
    clearInterval(orphaned);
    clearInterval(tracking);
    // Whatever the command left behind, in its group, carrying its token or seen as its descendant, ends with it.
    sweep(child.pid, token, {known});
    const [status, signal] = outcome;
    watchdog.stdin.end('done\n', () => {
      if (signal) {
        for (const name of FORWARDED) process.removeAllListeners(name);
        process.kill(process.pid, signal);
      } else process.exitCode = status;
    });
  };
  for (const stream of streams) stream.on('close', over);
  child.on('exit', (...result) => {outcome = result; over();});
}

// The watchdog: when the supervisor's pipe closes without `done`, the supervisor died before finishing, so the command
// group, every process carrying the token, every descendant the supervisor reported (as "pid start" lines) that is still
// that process, and every holder of the FIFOs `ids` are killed.
function watch([pgid, token, ...ids], {input = process.stdin, end = sweep, exit = process.exit} = {}) {
  let received = '';
  input.on('data', chunk => {received += chunk;});
  input.on('end', () => {
    const lines = received.split('\n');
    if (!lines.includes('done')) {
      const known = new Map(lines.flatMap(line => {
        const fields = /^(\d+) (.+)$/.exec(line);
        return fields ? [[Number(fields[1]), fields[2]]] : [];
      }));
      end(Number(pgid), token, {known, holding: () => ids.length ? fifoHolders(ids) : []});
    }
    exit(0);
  });
}

// The result `run` would give for the command itself: its status, its signal, its output, and an `error` when it did not start
// or ran out of time.
function supervised(run, argv, seconds, settings) {
  const result = run(process.execPath, [__filename, String(seconds), ...argv],
    {...settings, timeout: (Number(seconds) + BACKSTOP_SECONDS) * 1000, killSignal: 'SIGKILL', stdio: ['pipe', 'pipe', 'pipe', 'pipe']});
  const [, , , report] = result.output;
  const {output, ...outcome} = result;
  if (!report) return outcome;
  const {code, message} = JSON.parse(report);
  return {...outcome, status: null, error: Object.assign(new Error(message), {code})};
}

if (require.main === module) {
  const [mode, ...rest] = process.argv.slice(2);
  if (mode === 'watch') watch(rest);
  else supervise([mode, ...rest]);
}

module.exports = {supervised, signalGroup, processes, track, related, holders, fifoHolders, fifo, channels, sweep, watch, MARK, KILL_GRACE_MS, TRACK_MS};
