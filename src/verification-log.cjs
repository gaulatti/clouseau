'use strict';

// Says in a CI log which verification command ran, how it ended and why the step failed.
// It only writes: what passes or fails is decided by the verification result, never here.

const fs = require('node:fs');
const cp = require('node:child_process');

const SIGNALS = ['SIGINT', 'SIGTERM'];
const writeError = line => fs.writeSync(2, `${line}\n`);

const label = (index, argv) => `command ${index + 1} ${JSON.stringify(argv)}`;
const interrupted = result => SIGNALS.includes(result.signal) && result.error?.code !== 'ETIMEDOUT';

function ending(command) {
  if (command.error) return `did not complete (${command.error.code || command.error.message})`;
  if (command.signal) return `ended by ${command.signal}`;
  return `exit status ${command.exit_code}`;
}

function belowThreshold(parts, counts) {
  const exact = value => value && value.lines[0] > 0 && ['lines', 'branches'].every(metric => value[metric][0] === value[metric][1]);
  const low = parts.filter((part, index) => !exact(counts?.[index])).map(part => part.report);
  return low.length ? low.join(', ') : 'total';
}

// The first thing that made the verification not pass, or null when it passed.
function failureReason(verification, parts, counts) {
  const index = verification.commands.findIndex(command => command.exit_code !== 0 || command.error);
  if (index >= 0) return `${label(index, verification.commands[index].argv)}: ${ending(verification.commands[index])}`;
  const coverage = verification.coverage;
  if (coverage.status === 'unavailable') return `coverage unavailable: ${coverage.error}`;
  if (coverage.artifact_freshness !== 'observed_current_run') return 'coverage report was not written by this run';
  return coverage.status === 'below_threshold' ? `coverage below threshold: ${belowThreshold(parts, counts)}` : null;
}

function createLog({write = writeError, runner = process, now = Date.now} = {}) {
  const ignore = () => {};
  let number = 0;
  let started = 0;
  return {
    open() {for (const signal of SIGNALS) runner.on(signal, ignore);},
    close() {for (const signal of SIGNALS) runner.removeListener(signal, ignore);},
    start(argv) {
      started = now();
      write(`clouseau: ${label(number, argv)} started`);
    },
    end(argv, result) {
      const command = {exit_code: result.status, signal: result.signal, error: result.error};
      write(`clouseau: ${label(number, argv)}: ${ending(command)} after ${((now() - started) / 1000).toFixed(1)}s`);
      // A cancelled step ends here: later commands would be cancelled too.
      if (interrupted(result)) {
        write(`clouseau: failed: verification interrupted by a signal (${result.signal}) during ${label(number, argv)}`);
        runner.exit(143);
      }
      number += 1;
    },
    // The caller decides the exit code after this returns, so the reason is written last, and only when the step fails.
    finish(reason) {
      if (reason) runner.once('exit', code => {if (code !== 0) write(`clouseau: failed: ${reason}`);});
    },
  };
}

// Only a real run inside GitHub Actions is narrated; local reviews and injected runners stay quiet.
function defaultLog(run, environment = process.env) {
  return run === cp.spawnSync && environment.GITHUB_ACTIONS === 'true' ? createLog() : null;
}

module.exports = {createLog, defaultLog, failureReason};
