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
// new process group, held at a gate, and marks the command's environment with a token of its own, so that descendants which
// leave the group (`setsid`, `setpgid`, a daemonizing test server) can still be found. It then starts a detached watchdog,
// outside both the review's process group and the command's, and tells it the token, the command's pid and its start time
// on the watchdog's input (never in its arguments, so no look for the token can take the watchdog for the command's, and no
// sweep ever signals it). The gate opens only once the watchdog has answered that it holds the command's identity: if the
// watchdog cannot start, exits, or cannot be told, the supervisor reports that and exits with the gate shut, and if the
// supervisor dies before opening the gate, the gate sees its end of the gate pipe close and exits without running the
// command. So no command ever runs without a watchdog that knows it. The supervisor also reads the
// process table every 250 ms and remembers every descendant of the command by pid and start time, so one that loses its
// parent stays known (and a later process that reuses its pid is never mistaken for it). The command's pid and group are
// signalled only while they are still the command's: once the command has exited, a live process with its pid is another
// process that reused it, and neither it nor its group is signalled. The command writes into channels that only the supervisor reads,
// and the supervisor copies them to the review: a descendant that keeps them open can delay the supervisor, never the review,
// and the supervisor's limit still applies. On Linux the channels are FIFOs the supervisor makes, so a process holding one is
// found by the FIFO's identity in /proc; elsewhere they are Node's pipes, whose holders `lsof` finds by their far end.
//
// The command is over when it has exited and its output has closed. Then, or when the time is up, or when the review that
// started it is gone, the supervisor kills all of the above. Signals a cancelled run sends are forwarded to the group and
// followed by SIGKILL after a short grace. The watchdog does the same kill if the supervisor itself dies without finishing,
// for example when the review's whole group is SIGKILLed; the supervisor tells it the command's pid, every descendant it has
// seen and the identity of the FIFOs. What the supervisor cannot say on the
// copied streams, an error that kept the command from starting (a watchdog that did not take over included) or the timeout,
// it writes as JSON on descriptor 3, after the kill.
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
const {O_RDONLY, O_WRONLY, O_NONBLOCK, X_OK} = fs.constants;
// The command starts as this shell, which waits on descriptor 3 for the supervisor's `go` and then replaces itself with the
// command (same pid, same start time, same group). If the supervisor dies first, the read sees the pipe close and the shell
// exits without running the command.
const GATE = 'read -r go <&3 || exit 125; exec "$0" "$@" 3<&-';
const SHELL = '/bin/sh';

// Sends `signal` to the whole process group led by `pid`; a group that has already exited has nothing left to signal.
function signalGroup(pid, signal, kill = process.kill) {
  try {kill(-pid, signal);} catch {/* the group is already gone */}
}

// Every live process as {pid, ppid, start, marked}. `start` is its start time, which tells it from a later process that
// reuses its pid. `marked` says its environment carries `token`; with no token the environment is not read, and an
// environment that cannot be read leaves the process listed but unmarked. Linux exposes
// each process's parent, start time and environment in /proc; other systems list them with `ps -E`, which shows the
// environment of the user's own processes except the system's protected binaries (on macOS, /bin/sleep for example).
function processes(token, {platform = process.platform, readdir = fs.readdirSync, readFile = fs.readFileSync, run = cp.spawnSync} = {}) {
  if (platform === 'linux') {
    return readdir('/proc').filter(name => /^\d+$/.test(name)).flatMap(name => {
      let stat;
      try {stat = readFile(`/proc/${name}/stat`, 'latin1');} catch {return [];}
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      // An environment that cannot be read (a non-dumpable process, for example) only leaves the process unmarked: its pid
      // and start time still identify it, so a descendant already tracked is still found.
      let marked = false;
      if (token) try {marked = readFile(`/proc/${name}/environ`, 'latin1').includes(token);} catch {/* unreadable: unmarked */}
      return [{pid: Number(name), ppid: Number(fields[1]), start: fields[19], marked}];
    });
  }
  const listing = run('/bin/ps', ['-axww', ...token ? ['-E'] : [], '-o', 'pid=,ppid=,lstart=,command='],
    {encoding: 'latin1', maxBuffer: 256 * 1024 * 1024, env: {...process.env, LC_ALL: 'C'}});
  return String(listing.stdout || '').split('\n').flatMap(line => {
    const fields = /^\s*(\d+)\s+(\d+)\s+(\S+ \S+ +\d+ [\d:]+ \d+)(.*)$/.exec(line);
    return fields ? [{pid: Number(fields[1]), ppid: Number(fields[2]), start: fields[3], marked: Boolean(token) && fields[4].includes(token)}] : [];
  });
}

// Adds to `known` (pid to start time) `root`, when given, and every live process whose parent is in `known` as that same
// process, and returns the entries it added. The supervisor names `root` only on its first look, while the command is held
// at the gate and its pid cannot belong to anyone else; later looks follow `known` alone, so a process that reuses the
// command's pid after it exits is never taken for it. Run while the command runs, it keeps a descendant known after its
// parent exits.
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

// `pids`: the processes that carry `token`, that are still the process `known` recorded under their pid (the command
// itself included), or that descend from one of those (followed through parents that are still alive). Never the caller.
// `group`: whether the process group led by `leader` is still the command's. It is while the leader is alive as the process
// `known` recorded, and after the leader has exited while no other process has its pid: a pid is not given to a new process
// while a group of that number still has members. A live process with the leader's pid and another start time reused it,
// so the group of that number is no longer the command's (and neither is that process). A leader whose start time was never
// recorded is never signalled.
function related(token, leader, {known = new Map(), ...deps} = {}) {
  const table = processes(token, deps);
  const found = new Set(table.filter(entry => entry.marked || known.get(entry.pid) === entry.start).map(entry => entry.pid));
  for (let size = -1; size !== found.size;) {
    size = found.size;
    for (const entry of table) if (found.has(entry.ppid)) found.add(entry.pid);
  }
  const holder = table.find(entry => entry.pid === leader);
  const group = known.has(leader) && (!holder || holder.start === known.get(leader));
  return {pids: [...found].filter(pid => pid !== process.pid), group};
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

// Kills the process group led by `leader` while it is still the command's, every process that `find` relates to it (see
// `related`), and every process `holding` names, repeating while new ones appear; never a pid in `spare` (the watchdog,
// which must outlive a sweep the supervisor does not finish). The table is read before the first kill, while the leader's
// descendants still have it as their parent.
function sweep(leader, token, {holding = () => [], known = new Map(), kill = process.kill, find = related, spare = []} = {}) {
  for (let pass = 0; pass < SWEEP_PASSES; pass++) {
    const {pids, group} = find(token, leader, {known});
    const targets = [...new Set(pids.concat(holding()))].filter(pid => !spare.includes(pid));
    if (group) signalGroup(leader, 'SIGKILL', kill);
    for (const pid of targets) try {kill(pid, 'SIGKILL');} catch {/* already gone */}
    if (!targets.some(pid => pid !== leader)) return;
  }
}

// Sends a forwarded `signal` to the process group led by `leader`, while it is still the command's (see `related`).
function forward(leader, signal, token, {known = new Map(), kill = process.kill, find = related} = {}) {
  if (find(token, leader, {known}).group) signalGroup(leader, signal, kill);
}

// The error spawning `program` would give when it cannot be run, found before the command is started behind the gate (the
// gate's shell would report a failed exec only as its own exit status): as execvp does, a name with a slash is taken as it
// is and any other is searched for in `PATH`, going on past a candidate that cannot be run; ENOENT when no candidate
// exists or the interpreter its `#!` line names does not (see `interpreter`), EACCES when one exists that is not an
// executable file or names such an interpreter. Null when it can be run.
function unavailable(program, {PATH = '/usr/bin:/bin'} = {}, directory = process.cwd()) {
  let code = 'ENOENT';
  for (const prefix of program.includes('/') ? [''] : PATH.split(':')) {
    const candidate = path.resolve(directory, prefix, program);
    try {
      fs.accessSync(candidate, X_OK);
      const refused = fs.statSync(candidate).isFile() ? interpreter(candidate, directory) : 'EACCES';
      if (!refused) return null;
      if (refused === 'EACCES') code = 'EACCES';
    } catch (error) {if (error.code === 'EACCES') code = 'EACCES';}
  }
  return Object.assign(new Error(`spawn ${program} ${code}`), {code});
}

// The first bytes of `file`, as many as the kernel reads for a `#!` line.
function head(file) {
  const fd = fs.openSync(file, O_RDONLY);
  try {
    const buffer = Buffer.alloc(256);
    return buffer.toString('latin1', 0, fs.readSync(fd, buffer, 0, buffer.length, 0));
  } finally {fs.closeSync(fd);}
}

// The error execve gives for the executable `file` because of the interpreter its `#!` line names: ENOENT when that
// interpreter does not exist, EACCES when it is not an executable file. Null when it has no `#!` line, cannot be read (an
// execute-only binary), or names an interpreter that can be run; an interpreter that is itself a script is not followed.
function interpreter(file, directory, {read = head} = {}) {
  let line;
  try {line = read(file);} catch {return null;}
  const named = /^#![ \t]*([^ \t\n\0]+)/.exec(line);
  if (!named) return null;
  const target = path.resolve(directory, named[1]);
  try {
    fs.accessSync(target, X_OK);
    return fs.statSync(target).isFile() ? null : 'EACCES';
  } catch (error) {return error.code === 'EACCES' ? 'EACCES' : 'ENOENT';}
}

// Opens the gate (`open`) once the watchdog answers `expected`, which it does once it holds the command's identity. A
// failure before that (the watchdog cannot be started, exits, closes its answer, or its input cannot be written) calls
// `abort` instead, with an EWATCHDOG error, and the gate stays shut. Whatever happens after the answer is ignored here.
function handoff(watchdog, expected, {open, abort}) {
  let settled = false;
  let heard = '';
  const settle = cause => {
    if (settled) return;
    settled = true;
    watchdog.stdout.destroy();
    if (cause) abort(Object.assign(new Error(`the watchdog did not take over cleanup: ${cause.message}`), {code: 'EWATCHDOG'}));
    else open();
  };
  watchdog.on('error', settle);
  watchdog.on('exit', () => settle(new Error('it exited')));
  watchdog.stdin.on('error', settle);
  watchdog.stdout.on('data', chunk => {
    heard += chunk;
    if (heard.startsWith(`${expected}\n`)) settle(null);
  });
  watchdog.stdout.on('end', () => settle(new Error('it closed its answer')));
}

// Writes all of `chunk`, or drops it when the review no longer reads.
function copy(fd, chunk) {
  try {
    for (let offset = 0; offset < chunk.length;) offset += fs.writeSync(fd, chunk, offset);
  } catch {/* the review stopped reading; the command still runs to its end or its limit */}
}

function supervise([seconds, program, ...args], {spawn = cp.spawn, kill = process.kill} = {}) {
  const report = error => {
    try {fs.writeSync(REPORT, JSON.stringify({code: error.code, message: error.message}));} catch {/* nobody reads the report */}
  };
  const fail = error => {report(error); process.exit(127);};
  const token = crypto.randomBytes(16).toString('hex');
  const env = {...process.env, [MARK]: [process.env[MARK], token].filter(Boolean).join(',')};
  const missing = unavailable(program, env);
  if (missing) return fail(missing);
  const parent = process.ppid;
  const io = channels();
  const ignore = () => {/* the other end is gone; the supervisor still kills on every path */};
  const child = spawn(SHELL, ['-c', GATE, program, ...args], {detached: true, stdio: [...io.stdio, 'pipe'], env});
  child.on('error', fail);
  if (!child.pid) return;
  const gate = child.stdio[3];
  gate.on('error', ignore);
  // The watchdog learns the token and the command on its input; the gate opens once it has answered.
  const watchdog = spawn(process.execPath, [__filename, 'watch', ...io.ids], {detached: true, stdio: ['pipe', 'pipe', 'ignore']});
  watchdog.unref();
  // On an abort the gate shell is killed before the exit (`child.kill` never signals a pid already reaped): it holds the
  // FIFOs' write ends, and Node's exit waits for the reads on them to end.
  handoff(watchdog, `ready ${child.pid}`, {open: () => gate.end('go\n'), abort: error => {child.kill('SIGKILL'); fail(error);}});
  watchdog.stdin.write(`token ${token}\n`);
  const spare = [watchdog.pid];
  const known = new Map();
  // Signals are forwarded from the moment the command exists.
  let grace = null;
  for (const signal of FORWARDED) {
    process.on(signal, () => {
      forward(child.pid, signal, token, {known, kill});
      grace ??= setTimeout(() => stop(), KILL_GRACE_MS);
    });
  }
  const follow = root => {for (const {pid, start} of track(root, known)) watchdog.stdin.write(`${pid} ${start}\n`);};
  // The command's identity is recorded while it waits at the gate, and the gate opens once the watchdog has answered for it.
  follow(child.pid);
  watchdog.stdin.write(`leader ${child.pid}\n`);
  const streams = io.streams(child);
  streams[0].on('data', chunk => copy(1, chunk));
  streams[1].on('data', chunk => copy(2, chunk));
  const tracking = setInterval(() => follow(null), TRACK_MS);
  const stop = () => {
    follow(null);
    sweep(child.pid, token, {known, holding: () => io.holders(child), kill, spare});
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
    sweep(child.pid, token, {known, kill, spare});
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

// The watchdog: once the supervisor has named the command (a "leader pid" line), it answers "ready pid" on `output`, and
// only then does the supervisor open the command's gate. When the supervisor's pipe closes without `done`, the supervisor
// died before finishing, so the command group while it is still the command's, every process carrying the token (a
// "token" line), every descendant the supervisor reported (as "pid start" lines, the command first) that is still that
// process, and every holder of the FIFOs `ids` are killed. A supervisor that died before the answer never opened its gate,
// so the command never ran.
function watch(ids, {input = process.stdin, output = process.stdout, end = sweep, exit = process.exit} = {}) {
  let received = '';
  let answered = false;
  output.on('error', () => {/* the supervisor is gone; its input ends too, and that decides */});
  input.on('data', chunk => {
    received += chunk;
    const named = /^leader (\d+)\n/m.exec(received);
    if (named && !answered) {
      answered = true;
      output.write(`ready ${named[1]}\n`);
    }
  });
  input.on('end', () => {
    const lines = received.split('\n');
    if (!lines.includes('done')) {
      const token = lines.map(line => /^token (\S+)$/.exec(line)).find(Boolean)?.[1] ?? null;
      const leader = lines.map(line => /^leader (\d+)$/.exec(line)).find(Boolean);
      const known = new Map(lines.flatMap(line => {
        const fields = /^(\d+) (.+)$/.exec(line);
        return fields ? [[Number(fields[1]), fields[2]]] : [];
      }));
      end(leader ? Number(leader[1]) : null, token, {known, holding: () => ids.length ? fifoHolders(ids) : []});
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

module.exports = {supervised, supervise, signalGroup, processes, track, related, holders, fifoHolders, fifo, channels, sweep, forward,
  unavailable, interpreter, handoff, watch, MARK, KILL_GRACE_MS, TRACK_MS};
