# Verification supervisor

`src/verification-supervisor.cjs` runs one local verification command and ends every process the command started. Its
interface is `supervised(run, argv, seconds, settings)`: `run` is `child_process.spawnSync`, `argv` the command, `seconds`
the command's limit and `settings` the review's `spawnSync` settings (working directory, encoding, output buffer and the
credential-filtered environment). It returns what `spawnSync` would return for the command itself (status, signal, output,
and an `error` when the command could not start or ran out of time, `ETIMEDOUT`).

**Status in this revision: standalone.** Nothing in this revision loads the module. Local review's runner
(`executeVerification` in `src/local-cli.cjs`) still runs every verification command directly with `spawnSync` and its own
timeout, so none of the behaviour below applies to local review yet: a background service a recipe command starts still
outlives it, as before. Wiring the runner to the module (it loads it when `src/verification-supervisor.cjs` exists) is the
companion change, gaulatti/clouseau#278 (per-command verification timeouts); the behaviour below takes effect for local
review only once both changes are merged. Until then it applies to code that calls `supervised` itself, such as this
module's tests.

The supervisor kills every process in the command's process group, every process that carries the command's token,
every process still holding the command's output, every live descendant of the command, and every descendant it has seen
since the command started:

- The command leads a process group of its own, and its environment carries a token (`CLOUSEAU_VERIFICATION_RUN`), so
  descendants that leave the group (`setsid`, `setpgid`, a daemonizing test server) can still be found. On macOS, `ps`
  cannot show the environment of protected system binaries; on Linux a process whose environment cannot be read (a
  non-dumpable one, for example) is unmarked but still identified by its pid and start time.
- The command starts at a gate (a `/bin/sh` that replaces itself with the command, keeping its pid) and waits there until
  the watchdog (below) has answered that it holds the command's pid and start time. If the watchdog cannot be started,
  exits, closes its answer or cannot be written to before answering, the supervisor reports `EWATCHDOG` (status null, as
  for a command that could not start), kills the gate shell and exits without the gate ever opening; a watchdog that never answers leaves the gate
  shut until the limit (`ETIMEDOUT`). If the supervisor dies before opening the gate, the gate sees its pipe close and
  exits without running the command. So the command never runs without a watchdog that knows it.
- A program that cannot be run is refused before the gate with the error `spawn` gives (`ENOENT`, or `EACCES` when it is
  not an executable file), found in `PATH` as `execvp` does. That includes an executable script whose `#!` line names an
  interpreter that does not exist (`ENOENT`) or is not an executable file (`EACCES`): once the gate has opened, a failed
  exec would only show as the gate shell's exit status. An interpreter that is itself a script is not followed, so a
  missing interpreter one level further down shows as the shell's exit status rather than `ENOENT`.
- Every 250 ms the supervisor reads the process table and remembers each descendant of the command by pid and start time.
  A descendant it has seen stays known after its parent exits and it is reparented, whatever its group or environment;
  the start time keeps a later process that reuses the pid from being mistaken for it.
- The command writes into channels only the supervisor reads: on Linux FIFOs the supervisor makes (so every process
  holding one is found by the FIFO's identity in `/proc`), elsewhere Node's pipes (whose holders `lsof` finds). A
  descendant that keeps them open cannot hold up the review: the command is over when it has exited and its output has
  closed, and the limit covers both.
- When the command is over, the supervisor kills everything above that is left. Once local review runs its commands
  through the supervisor (with #278), a recipe command must therefore not leave a server running for a later command; it
  starts and stops what it needs. The engine before the supervisor let such a server live on, so this change is declared
  review-incompatible: receipts issued under the earlier semantics are not carried forward
  ([receipt compatibility](receipt-compatibility.md)).
- The command's pid and process group are signalled only while they are still the command's: while the command is alive as
  the process recorded at the gate, or after it has exited while no process has its pid (a pid is not given to a new
  process while a group of that number has members). A live process with the command's pid and another start time reused
  the pid, so neither it, its descendants nor the group of that number is signalled; the command's other processes are
  still found by their token, their recorded identity and the output they hold.
- When the time is up, the supervisor kills first and only then reports the timeout, so a review that stopped reading
  cannot keep the command alive.
- `SIGINT`, `SIGTERM` and `SIGHUP` are forwarded to the group and followed by `SIGKILL` after 5 seconds.
- If the review goes away, killed alone or with its whole process group, the command goes too: the supervisor notices it
  has a new parent, and a detached watchdog kills the command if the supervisor itself dies without finishing, at any
  point after the command exists. The supervisor tells the watchdog the command's token, its pid, every descendant it has
  seen and the identity of the FIFOs on the watchdog's input, never in its arguments, so no look for the token can take
  the watchdog for one of the command's processes, and every sweep spares the watchdog's pid: a supervisor killed in the
  middle of its own sweep leaves the watchdog to finish it. The review also bounds the
  supervisor, at the command's limit plus 30 seconds.

What stays bounded: the review always returns within the command's limit, or within the limit plus 30 seconds if the
supervisor itself hangs. On Linux the same 30 seconds apply when a process still holding the command's output survives
the kill (one the supervisor cannot see or kill, below): the supervisor's read of that FIFO only ends when every writer is
gone, so the review's own bound ends the supervisor.

What can survive is a descendant that does all of the following at once:

- leaves the command's process group;
- carries no token the supervisor can read: it was started with a cleared environment (`env -i`, Node `spawn` with
  `env: {}`), or on macOS it is a protected system binary such as `sh`, `bash` or `perl`;
- holds neither output stream (it redirected or closed them);
- loses its parent before the supervisor's next look at the process table, that is within 250 ms of being started.

On macOS one more case survives when the supervisor itself is killed (for example with the review's whole process group):
a descendant that meets the first, second and last condition above while it still holds the output. The watchdog finds
output holders through the supervisor's own pipe descriptors, which are gone with the supervisor; on Linux it finds them
through the FIFOs' identity, so the case does not arise there.

One case of pid reuse is not told apart: after the command has exited, its pid is reused by an unrelated process that
makes itself a group leader, starts members of that group and exits, all before the next kill. The group of that number
then has members but no leader, which is also what the command's own group looks like after the command exits, so it is
signalled.

On Linux, a FIFO held only by a process of another user (a set-user-ID program) is not visible in `/proc`; where `mkfifo`
is unavailable the supervisor falls back to Node's pipes and Linux has no output-holder lookup. Closing the remaining gap
needs containment that an unprivileged Node 22 program cannot set up: a child subreaper (`prctl(PR_SET_CHILD_SUBREAPER)`,
which Node does not expose), a PID namespace or a delegated cgroup. macOS offers no subreaper at all, so there the same
bound is the best available.
