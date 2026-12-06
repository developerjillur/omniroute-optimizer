# Service priority and database maintenance (2026-12-06)

Root cause and fix of the repeated "Server error" in Claude sessions and of the overloaded Mac, with the measurements.
The tools named here are in `nexa/deploy/`: `omni-daemon-priority.sh`, `omni-db-compact.sh` with
`omni-db-compact.cjs`, and `omni-load-ab-test.sh`.

Session of 2026-12-06, 21:37 to 22:15 (Asia/Dhaka). All numbers below were measured in this session on this Mac
(Mac Studio M4 Max, 10 performance + 4 efficiency cores, 36 GB).

## What the owner saw

- Claude sessions showing "Server error" again and again, with "Try again".
- https://omni.local slow or not loading.
- The Mac "overloaded" with only two or three sessions running.

## Where OmniRoute runs from

Everything that runs is on the internal SSD. Nothing in the request path touches an external drive.

| Part | Location |
| --- | --- |
| Runtime (v3.8.54) | `~/.omniroute-runtime` (internal) |
| Data, database, logs | `~/.omniroute-local` (internal), database `storage.sqlite` 4.4 GB |
| Source clone and builds | `~/Developer/OmniRoute`, `~/.omniroute-builds` (internal) |
| Nightly backups | `~/.omniroute-local/backups` is a link to a folder on the external work volume |
| External setup drive | only the setup kit (documents, scripts, release archives). `lsof` on the server and the bridge shows no open file under `/Volumes` |

## Root cause 1: the service ran at "utility" priority and starved under load

`launchd` starts a job with no `ProcessType` as a "standard daemon": `spawn type = daemon (3)`, base priority 20,
where an app runs at 31. The OmniRoute router is one single-threaded Node process. Every Claude request of every
session goes through it (`/etc/hosts` sends `api.anthropic.com` to the local Agent Bridge). When other work loads the
CPUs (renders, ffmpeg), the router got about 10 to 17 percent of one core, its queue grew, and the bridge answered
"Agent Bridge could not reach the local router", which the Claude app shows as "Server error".

Seen live at 21:40, load average 80 to 97: `/api/health` took 17 to 20 s or timed out, the router process showed
17 percent CPU while its main thread was never idle, and the V8 sampler got 777 samples in 25 s where 25,000 were due.
Once the load fell, the same endpoint answered in 3 ms with no change to OmniRoute.

Controlled test (`nexa/deploy/omni-load-ab-test.sh`, arguments: busy threads, nice, seconds): three loops requesting `/login` from the router, plus 84 busy
threads, 15 s.

| Case | Before (priority 20) | After (priority 31) |
| --- | --- | --- |
| No load: pages served in 10 s | 1,649 | 1,410 |
| 84 busy threads: pages in 15 s | 63 | 656 |
| 84 busy threads: health p50 / p90 | 336 ms / 582 ms | 5 ms / 20 ms |
| 84 busy threads at nice 10 (what jpo does): pages in 15 s | 50 | 884 |
| 84 busy threads at nice 10: health p50 / p90 | 336 ms / 1,098 ms | 6 ms / 14 ms |

Fix applied: `ProcessType = Interactive` in `~/Library/LaunchAgents/com.nexalance.omniroute.plist`, service reloaded
at 22:04. Now `spawn type = interactive (4)`, router and bridge at priority 31. The same key is in the plist template
of `nexa/deploy/omni-ctl.sh` and in the plist that `nexa/deploy/install-native-ingress.sh` writes, so a later
`omni-ctl enable` or ingress reinstall keeps it. Plist backup:
`~/.omniroute-local/plist-backups/`.

Root daemons (applied 22:38 with the owner's yes, through the admin dialog): the two root daemons in front of the router had the same problem.
`com.nexalance.omniroute-native-ingress` (127.0.0.1:443, every Claude request) and `com.nexalance.omni-local`
(https://omni.local) both run at priority 20. Under the same 84-thread load a TLS handshake through them took
115 to 370 ms, against 4 to 18 ms idle. The fix is `~/.omniroute-runtime/omni-daemon-priority.sh`
(source: `nexa/deploy/omni-daemon-priority.sh`). It adds the one key, keeps a copy of each plist and rolls back a daemon
that does not come up. After it both daemons run at priority 31, `spawn type = interactive (4)`. Under the same
84-thread load, three samples each: ingress handshake 35 to 143 ms (was 193 to 370 ms), omni.local handshake 127 to
271 ms (was 115 to 304 ms, so no clear change there in so small a sample).

## Root cause 2: a stranded lock in the ECC plugin's observe hook

The hook `~/.claude/plugins/cache/ecc/ecc/2.2.0/skills/continuous-learning-v2/hooks/observe.sh` runs before and after every tool call. On macOS it guards a counter
with a `mkdir` lock and, by design, never reclaims a stale one. A hook killed while holding it leaves the lock for
good, and from then on every call spins 100 times through `sleep 0.02`.

- The lock folder `.observer-signal-counter.lock` directly inside `~/.local/share/ecc-homunculus/` was stranded on
  2026-11-10 14:02. This is the lock of every session whose folder is not a git repository.
- `projects/8c0724f6a7c6/` (FFmpeg-v2) got one on 2026-12-06 01:04.

Measured: one hook call took 3.5 to 3.6 s with the lock and 0.18 s without; one spin costs 0.6 s of CPU and 100
extra processes. The global folder recorded 4,000 to 10,000 hook events a day in the last nine days, so 0.4 to 1.0
million needless processes a day. This is real waste and it inflates the load figures, but in CPU it is about an
hour a day: it is a contributor to the overload, not the whole of it.

The observer this hook feeds never ran here: no observer pid or log, no instinct or evolved file, 646 MB of archived
observations.

Fix applied: both empty lock folders moved to `~/.local/share/ecc-homunculus/.stale-locks-quarantine-20261206/`
(nothing deleted), and the plugin's own switch `~/.local/share/ecc-homunculus/disabled` created. A hook call now
takes 0.06 s and writes nothing. To turn the observer back on, delete that file.

## What the overload itself is

jpo's own log (`~/Library/Logs/JillurPcOptimizer/watch.log`) gives the history:

| Day | Claude processes (median) | Load median | Load p90 |
| --- | --- | --- | --- |
| 2026-11-18 | 9 | 3.6 | 7.2 |
| 2026-12-04 | 10 | 16.7 | 125.1 |
| 2026-12-05 | 13 | 50.4 | 123.5 |
| 2026-12-06 | 11 | 83.0 | 164.9 |

With every session stopped the load fell to 4 and the CPUs were 87 percent idle, so the load is the sessions' own
work (at 21:40: an ffmpeg frame extraction at 240 to 265 percent, render chains, plus the hook spin above). That
work is legitimate. What made it feel broken is that the router starved under it, each session then hung on
"Server error" and retried. Root cause 1 removes that link.

## Not a cause, checked

- The external drives: not in the path (table above).
- The `uncaughtException: aborted` lines (4,000+ an hour at the worst): clients giving up on the stalled router.
  They stopped at 21:56 with the load and have been 0 since the reload.
- Retention cleanup: it runs (47 passes in the logs, 0 errors). The database is large because of use, not a leak.

## Left for the owner to decide

1. Database size. `storage.sqlite` is 4.4 GB and will keep growing: `retention.usageHistory` is 365 days (1.0
   million rows in 66 days) and `retention.quotaSnapshots` is 90 days (1.58 million rows). SQLite runs on the
   router's main thread with a 16 MB page cache. Shorter retention deletes history, so it is his call.
2. `~/.omniroute-local/db_backups/db_state-...pre-migration.sqlite`, 3.5 GB, from the 2026-12-05 23:08 migration.
   Deleting it frees 3.5 GB on the internal disk, which jpo reports 32 GB over its 300 GB goal.

## State after the fix (22:10)

Service running, interactive spawn type, router and bridge at priority 31. Since the 22:04 reload: 20 requests,
18 streams completed, 0 bridge errors, 0 aborted, 0 inspector ingest failures, 0 event loop stalls. `/api/health`
2 to 3 ms, `https://omni.local/` 22 ms. Not yet verified: a full working day with several heavy sessions.

## Second pass, 22:40 to 22:55: latency and capacity (owner: "run every remaining fix")

What the request path costs when the router is healthy, from the router's own log (10 requests of this session):
bridge intercept to router received p50 15 ms (p90 44 ms), router received to account chosen p50 10 ms (p90 14 ms).
So about 25 ms is added before a request leaves for Anthropic, on requests that take 4 to 28 s.

CPU profile of the router over 100 s with one active session (8 requests): main thread 3.7 percent busy, about
0.47 s of CPU per request. Of the busy time: web streams 24.5 percent, SQLite 8.2 percent (measured before the
compaction below), the loopback gzip between bridge and router 1.3 percent, logging 0.3 percent. No single removable
cost, so no code change was made. The ceiling is the one main thread: by this figure roughly 20 heavily active
sessions before it saturates, not measured with real sessions.

Database, done with `nexa/deploy/omni-db-compact.sh` (service stopped for 50 s, copy kept until the checks passed):

| | Before | After |
| --- | --- | --- |
| `storage.sqlite` | 4,184 MiB | 1,952 MiB |
| `conversation_turn_nodes` rows | 2,469,326 | 470,709 |
| `agentic_conversations` rows | 432,087 | 51,119 |
| `quota_snapshots` rows | 1,580,442 | 437,794 |
| Page cache | 16 MiB | 256 MiB |
| Memory-mapped part of the file | 256 MiB | the whole file (vmmap shows 1.9 G mapped) |

`integrity_check` ok, 0 foreign key rows. New retention, stored the way the dashboard stores it: conversation turn
nodes 7 days (was 30), quota snapshots 14 days (was 90), usage history 90 days (was 365, nothing is deleted by that
today because the oldest row is 66 days old). What was lost: turn-tree rows older than 7 days and quota samples older
than 14 days. The nightly backups up to 2026-12-05 21:00 UTC still hold them.

Deleted with the owner's yes: `db_backups/db_state-...pre-migration.sqlite` (3.5 GB). Internal disk free went from
149 GiB to 157 GiB once the temporary copy was removed, and `~/.omniroute-local` from 8.2 GB to 2.5 GB.
Since the 22:46 restart the application log has no error-level line, 0 bridge errors and 0 aborted requests.

Same 84-thread test at the end of the session:

| Case | At the start | Final |
| --- | --- | --- |
| 84 busy threads: pages in 15 s | 63 | 1,484 |
| 84 busy threads: health p50 / p90 | 336 ms / 582 ms | 3 ms / 10 ms |
| 84 busy threads at nice 10: pages in 15 s | 50 | 1,547 |
| 84 busy threads at nice 10: health p50 / p90 | 336 ms / 1,098 ms | 5 ms / 13 ms |

Looked at and left alone, with the reason:

- Per tool call the Claude side starts about 13 hook processes for a Bash call (9 PreToolUse and 7 PostToolUse
  entries in the user settings, 8 and 2 in ECC; not all match every tool). Their cost was not measured and they are
  the owner's guards, so nothing was changed there.
- Each session starts its own MCP servers; 10 sessions hold 10 Playwright MCP processes (728 MiB in jpo's status).
- `UV_THREADPOOL_SIZE`, log level, inspector capture: no measured cost that would justify a change.

## What keeps the fix in place

- `nexa/deploy/omni-ctl.sh` and `nexa/deploy/install-native-ingress.sh` write `ProcessType = Interactive`.
  Before this change a native ingress reinstall wrote its plist from scratch without the key and would have put
  the daemon back at priority 20.
- `bash nexa/deploy/omni-daemon-priority.sh --check-templates nexa/deploy` fails when a template loses the key,
  and `nexa/deploy/service-priority.test.mjs` runs it. `--check` reads the live plists and the running processes.
- The `com.nexalance.omni-local` daemon is written by the local setup kit, not by this overlay; the root mode of
  `omni-daemon-priority.sh` adds the key to it, and `--check` reports it.
- The retention and cache values live in the database (`key_value`, namespace `databaseSettings`), so a package
  update keeps them. `nexa/deploy/omni-db-compact.cjs` holds the same values and
  `nexa/deploy/omni-db-compact.test.mjs` checks what it writes and deletes.
