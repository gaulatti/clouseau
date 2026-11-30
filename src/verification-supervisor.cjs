'use strict';

// Runs one verification command in a process group of its own, so that everything the command started can be ended with it.
//
// `supervised` starts this file as a child of the review. The child starts the command as the leader of a new process group,
// gives it the review's standard streams, forwards the signals a cancelled run sends (to the whole group, which the command no
// longer shares with the review) and, when the time is up, kills the whole group. What the child cannot say on the shared
// streams, an error that kept the command from starting or the timeout, it writes as JSON on descriptor 3.
const fs = require('node:fs');
const cp = require('node:child_process');

const FORWARDED = ['SIGINT', 'SIGTERM', 'SIGHUP'];
const REPORT = 3;

// Sends `signal` to the whole process group led by `pid`; a group that has already exited has nothing left to signal.
function signalGroup(pid, signal, kill = process.kill) {
  try {kill(-pid, signal);} catch {/* the group is already gone */}
}

function supervise([seconds, program, ...args]) {
  const report = error => fs.writeSync(REPORT, JSON.stringify({code: error.code, message: error.message}));
  const child = cp.spawn(program, args, {detached: true, stdio: 'inherit'});
  const end = signal => signalGroup(child.pid, signal);
  for (const signal of FORWARDED) process.on(signal, () => end(signal));
  const timer = setTimeout(() => {
    report(Object.assign(new Error(`timed out after ${seconds} s`), {code: 'ETIMEDOUT'}));
    end('SIGKILL');
  }, Number(seconds) * 1000);
  child.on('error', error => {clearTimeout(timer); report(error); process.exit(127);});
  child.on('exit', (status, signal) => {
    clearTimeout(timer);
    if (signal) {
      for (const name of FORWARDED) process.removeAllListeners(name);
      process.kill(process.pid, signal);
    } else process.exitCode = status;
  });
}

// The result `run` would give for the command itself: its status, its signal, its output, and an `error` when it did not start
// or ran out of time.
function supervised(run, argv, seconds, settings) {
  const result = run(process.execPath, [__filename, String(seconds), ...argv],
    {...settings, timeout: undefined, stdio: ['pipe', 'pipe', 'pipe', 'pipe']});
  const [, , , report] = result.output;
  const {output, ...outcome} = result;
  if (!report) return outcome;
  const {code, message} = JSON.parse(report);
  return {...outcome, status: null, error: Object.assign(new Error(message), {code})};
}

if (require.main === module) supervise(process.argv.slice(2));

module.exports = {supervised, signalGroup};
