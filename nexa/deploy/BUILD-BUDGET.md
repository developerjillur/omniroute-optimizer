# Managed build resource budget

The managed updater and `node nexa/build.mjs` use `run-bounded-build.mjs`.
This controls the build process tree; it does not change the running gateway's
memory settings or the user's other applications.

Defaults:

| Setting                              | Value                                          |
| ------------------------------------ | ---------------------------------------------- |
| Node old-space heap per process      | 6144 MiB                                       |
| Next build workers                   | 1                                              |
| Start condition                      | 10 GiB of physical memory free (waits up to 45 min) |
| Peak RSS sampling interval           | 1 second (reporting only)                      |
| Scheduling priority                  | nice +10                                       |
| Next bundler                         | Webpack; parallelism 8, compile cache disabled |
| macOS build toolchain                | /usr/local/bin first in PATH                   |
| UV thread pool                       | 2                                              |
| Regression execution                 | Serial; UI maxWorkers 1                        |

The wrapper replaces inherited large `--max-old-space-size` values while keeping
other Node options. `NEXA_BUILD_HEAP_MB` accepts 1024 through 6144 and
`NEXA_BUILD_WORKERS` accepts 1 or 2. `NEXA_BUILD_RSS_MB` is still accepted and
shown in the report, but it is ignored: it limits nothing.

The build starts as soon as 10 GiB of physical memory is free (free, inactive and
speculative pages). If less is free, the wrapper checks again every 20 seconds
and prints one `[build-budget] waiting` line per check. It gives up with exit
code 75 only if 10 GiB never frees up within 45 minutes; the command is then
never started. Memory pressure, disk space and swap are not checked. Once the
build runs, nothing stops it: the wrapper only samples the process-tree RSS to
report the peak. A failed sample is ignored. Only Ctrl-C or SIGTERM to the
wrapper stops the build (exit code 75, its own process group only). Other
sessions must not be killed by name or port.

2026-12-10: the owner removed the budget rules after the guard refused or stopped
the v3.8.55 build twice under load from other sessions.

The measurements below date from the earlier watchdog.

The 2026-10-02 validation measured approximately 4.9 GiB peak RSS during the
initial typecheck/ratchet run. A deliberate allocating-child test verified that
the watchdog terminated an over-budget process. A 5 GiB production attempt exhausted its heap at 5162 MiB observed RSS.
A separate 6 GiB retry inherited Node 26 from the shell and also exhausted its
heap. Managed macOS builds now consistently prefer the installed Node 24
toolchain, disable unused compilation cache, and limit module parallelism to 8.
The revised profile completed the production build at 6530 MiB peak RSS.
Artifact 7a2186f62 passed packaging and the native Bridge package contract.
Its isolated server booted and reached Anthropic, but real inference returned
HTTP 429; production promotion remains blocked on a successful inference gate.

`build-candidate.sh` preserves the existing typecheck, ratchet, Bridge, UI,
security, artifact, and packaging gates. The updater still requires an isolated
real Claude completion before promotion. Subscription exhaustion is not a reason
to skip that gate or to enable paid extra usage.

Source files outside `nexa/` must remain pristine for the updater. Existing
uncommitted source work from another session is never discarded automatically.
An update will stop at the dirty-tree guard until its owner reconciles that work.

## Storage

Settings changes do not need a build or runtime backup. Package deployment keeps
the current package and the immediate rollback package/runtime. Old generated
artifacts may be removed only after checking the exact paths against the
`current`, `previous`, and `previous-runtime` references. Project files, user
history, credentials, failed-deployment evidence, and external-drive contents
are not automatic cleanup targets.

On 2026-10-02 the obsolete 43bc71075 package, its 20261002-150336 runtime copy,
and completed smoke-20261002-211555 residue were removed after that check.
Approximately 2.7 GB of generated data was reclaimed. Current 0bda6c400 and
immediate rollback f002e7654 archives, rollback runtime, and desktop backup were
retained.
