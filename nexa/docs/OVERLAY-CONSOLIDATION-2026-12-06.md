# Overlay consolidation (2026-12-06)

One line of the overlay is kept from here on. This note records how every earlier change was checked, what the one
line contains, what was left out and why, and what is live on the Mac.

## The one line

```text
GitHub main (2026-10-17)
  -> ... 171 commits ...
  -> ece31834  the router build that is live (dist/BUILD_SHA of the installed package)
  -> 0ede7f0c  the Agent Bridge that is live (first-output deadline no longer counts local queue time)
  -> f63d30dd  admitted body size kept for the response-start timeout   NOT LIVE: needs a router build
  -> 33fa4407  services at app priority, database compaction             templates NOT LIVE, applied by hand
  -> this commit (the note you are reading and the review fixes)
```

GitHub `main` is an ancestor of every commit above, so the line is a fast-forward of `main`. All 175 commits
from `main` to `33fa4407` are authored as Jillur Rahman with no co-author or tool trailer; one of them is a merge.

## How the earlier work was checked

1. Every overlay working clone on the machine was found by its `overlay-inventory.json`: 34 clones, none with
   uncommitted changes. Their branches and detached heads (170 refs) and the branches on GitHub were fetched into
   one clone, read-only.
2. Every ref was tested with `git merge-base --is-ancestor <ref> HEAD`. All but four are contained in the line.
   The four hold 11 commits that are not in it; each was reviewed, below.
3. The line was applied to the pristine upstream it names (`1c880c5c9`, v3.8.54): `nexa/check/pristine-base.mjs`
   passes and `nexa/apply.mjs --check` reports 776 patches and 218 additions compatible. A real apply gives 843
   tracked changes and 218 additions.
4. The applied tree was compared byte for byte with the installed package: `src/mitm/server.cjs` and all 21 files
   of `src/mitm/_internal/` are identical to the live ones. `dist/BUILD_SHA` of the live package is `ece31834`.
5. The `nexa/` tree of the source fork's `nexalance` checkout equals the tree of `0ede7f0c` exactly, so the fork
   holds nothing the line lacks.

## The 11 commits that are not in the line

| Commits | What | Verdict | Evidence |
| --- | --- | --- | --- |
| `e9075148`, `cef1321f` (2026-12-04, lab branches `fix/bridge-dashboard-poll`, `fix/bridge-state-domain-types`) | dashboard host diagnostics off the Bridge request loop; strict TypeScript check of the Bridge state tree | already in the line, squashed | they change 48 files; 44 are byte-identical in `49ec0e60` (2026-12-04 05:24, in the line) and the other 4 are longer there (`tsconfig.agent-bridge-state.json`, two SQLite adapter patches, `src__sse__services__auth.ts.patch`) |
| `412e80fb` to `9eb2e9ba` (9 commits, 2026-10-28 and 29, `feat/nexaomni-cloud`, `fix/cloud-native-media-parity`, both on GitHub) | NexaOmni cloud: a Docker deployment for a server, its API contract, backup and acceptance tools | left out, kept as its own branch | a different product from the local Mac package; its 7 source patches were cut against the v3.8.52-era source; a trial merge into the line gives 10 conflicts, three of them in the stream patches that carry the live Bridge fixes (`stream.ts`, `streamHandler.ts`, `streamReadiness.ts`). Two of its general patches (`nonStreamingResponseParse`, the `mitm-unexpected-child-exit` test) were later written into the line in their own form. Bringing it in needs those patches cut again on v3.8.54, a build and its acceptance run |

Nothing was deleted. The two left-out lines stay reachable as `parked/bridge-dashboard-lab-2026-12-04` and
`parked/nexaomni-cloud-2026-10-29` in the consolidation clone, and the cloud branches are on GitHub.

## Tests on the line

- `node --test nexa/tests/*.test.mjs`: 89 of 90 pass. `startup-data-retention.test.mjs` needs `typescript` from an
  installed source checkout (`NEXA_SOURCE_ROOT`) and was not run here.
- `node --test nexa/deploy/*.test.mjs` with the inventory test: 129 of 132 (4 of them new in this commit, for the
  root mode of `omni-daemon-priority.sh` against a stand-in launchctl). The 3 failures are in
  `smoke-api-key.test.mjs` (Node 24.15 refuses to strip types under `node_modules`); they fail the same way on
  `f63d30dd`.
- `tests/unit/agent-bridge-thinking-deadline.test.cjs` in the applied tree: 13 of 13.
- The TypeScript unit tests under `nexa/new/tests/unit/` need the application's dependencies and were not run in
  this pass; their last recorded runs are in the release notes of the commits that added them.

## Independent review of the three newest commits

A read-only reviewer (another model, given the diff and the applied tree, not the author's notes) checked
`ece31834..33fa4407`.

- `0ede7f0c`: sound. Waiting for the router's headers is credited up to 120 s; after the headers a large native turn
  still gets its full 140 s or 165 s; the downstream idle timeout grows by the same 120 s, so the Bridge's own
  deadline fires before the socket is closed for idleness. The 3 new tests fail on the old arithmetic.
- `f63d30dd`: sound. One low-impact edge is left as it is: the Bridge picks its size tier from the client's bytes
  and the router from the decoded body, so a body within a few bytes of 250,000 or 750,000 can land in different
  tiers on the two sides.
- `33fa4407`: one major and six minor findings, all in the new operator scripts, all fixed in this commit:
  `omni-db-compact.sh` now exits non-zero when the compaction fails or the Bridge does not come back, checks every
  copy of the rollback (the `-wal` too), refuses to overwrite a database that is still open, leaves the service
  stopped with the copy's path when a restore fails, and starts the service again on an interrupt.
  `omni-daemon-priority.sh` skips a daemon only when the running job is interactive (a plist that got the key after
  its job started is reloaded), stops when the old job does not unload, retries the bootstrap in the rollback and
  says whether the daemon is loaded. `omni-load-ab-test.sh` counts only HTTP 200 answers. The placement assertion
  of the plist test can no longer pass on a missing anchor.
- Still without an automated test: `omni-db-compact.sh` end to end (it stops the real service), the Bridge's
  queue-budget branch in `server.cjs` (its tests call the progress watcher directly), and `omni-db-compact.cjs`
  on the package's own SQLite driver (run by hand on a sample database; the tests use Node's built-in driver).

## What is not live yet

- `f63d30dd`: the router picks the response-start timeout from the real admitted body size (110, 130 or 155 s).
  It changes `src/shared/middleware/chatBodyAdmission.ts`, which is compiled into the router, so it needs a build.
  Until then a very large request can still end at 110 s.
- `33fa4407`: the plist templates. The live plists were given `ProcessType = Interactive` by hand on 2026-12-06,
  so the running services are already at priority 31; the templates matter at the next install.

## Keeping one line from here

1. Start every change from the tip of this line, in a clone of its own. Do not start from an older working clone.
2. One branch per change, merged back by fast-forward. No second long-lived line.
3. After any change under `nexa/`, stage it and run `node nexa/tests/write-overlay-inventory.mjs` (new in this
   commit; `--check` only compares). `nexa/tests/overlay-inventory.test.mjs` compares every file byte for byte.
4. Before a deploy: `nexa/check/pristine-base.mjs`, `nexa/apply.mjs --check`, the `nexa/tests` and `nexa/deploy`
   tests. After a deploy: `bash nexa/deploy/omni-daemon-priority.sh --check`.
5. A release records which commit is live (`dist/BUILD_SHA`), so the next comparison is one `cmp` away.

## Ledger: every commit from GitHub main to 33fa4407

| # | Commit | Date | Subject |
| --- | --- | --- | --- |
| 1 | `48b495de` | 2026-10-28 | fix: preserve native terminals and bound bridge DNS recovery |
| 2 | `9e22e031` | 2026-10-28 | fix: make overlay validation reproducible in shallow checkouts |
| 3 | `94bbab6c` | 2026-10-28 | test: retain explicit native regression results and canonical audit |
| 4 | `c0805f1d` | 2026-10-28 | test: cover existing native cache and stream compatibility |
| 5 | `c14be2e9` | 2026-10-28 | test: retain compiler failure diagnostics and verify release inputs |
| 6 | `eb6a8a20` | 2026-10-28 | fix: keep compiler receipts outside runtime environment contracts |
| 7 | `968fe6b6` | 2026-10-28 | fix: invalidate negative DNS cache and retain exact validation evidence |
| 8 | `7e87dcaa` | 2026-10-28 | fix: align preserved native overlay with OmniRoute v3.8.52 |
| 9 | `344d1ffa` | 2026-10-28 | fix: preserve overlay fixtures and long-context fallback rates |
| 10 | `9da2d628` | 2026-10-28 | fix: preserve migration identities and complete upgrade diagnostics |
| 11 | `b3c3d5a5` | 2026-10-28 | fix: preserve native accounting and compatibility in v3.8.52 |
| 12 | `d806ca64` | 2026-10-28 | fix: validate complete native output and historical schema upgrades |
| 13 | `a00f615a` | 2026-10-28 | fix: preserve native terminals and versioned validation history |
| 14 | `487662e1` | 2026-10-28 | fix: reject incomplete type measurements and repair upgrade fixture |
| 15 | `955ff840` | 2026-10-28 | fix: preserve filtered terminals and align resilience settings contracts |
| 16 | `c0914911` | 2026-10-28 | fix: align updater probes and preserve partial settings defaults |
| 17 | `614c46cc` | 2026-10-28 | test: preserve optional settings types before equality narrowing |
| 18 | `39cf0af2` | 2026-10-31 | fix(deploy): validate namespaced native cache migrations |
| 19 | `42cea457` | 2026-10-31 | style: align the overlay with normal commit formatting |
| 20 | `266eb388` | 2026-10-31 | test: model Bridge child exit events in teardown fixtures |
| 21 | `27fdb159` | 2026-10-31 | fix(deploy): verify compiled Bridge lifecycle chunks |
| 22 | `65049adf` | 2026-10-31 | fix(deploy): retain the pinned peer installation policy |
| 23 | `76bb251f` | 2026-11-05 | fix(translate): preserve tool-only Claude responses |
| 24 | `eae0a0b6` | 2026-11-05 | test(translate): cover production tool-only replies and existing regressions |
| 25 | `692558f8` | 2026-11-05 | fix(bridge): isolate client socket failures |
| 26 | `8bf36503` | 2026-11-05 | fix(ingress): retain mapped routes during Bridge recovery |
| 27 | `9f331726` | 2026-11-05 | test(native): require observed incident baseline failures |
| 28 | `68dba2d7` | 2026-11-06 | Fix native Bridge readiness and tool model routing after v3.8.52 upgrade |
| 29 | `a65f09dc` | 2026-11-06 | Fix inclusive token totals and preserve assistant phases |
| 30 | `b56b1378` | 2026-11-06 | Prepare isolated framework security lock validation |
| 31 | `a7d78b7c` | 2026-11-06 | Prepare scoped parser and sanitizer security updates |
| 32 | `4d4f8d87` | 2026-11-06 | Cover nested Undici majors in the dependency security graph |
| 33 | `e740ecde` | 2026-11-06 | Secure runtime dependencies and verify the installed graph |
| 34 | `f07e1c28` | 2026-11-06 | Prepare compatible security updates for validation tools |
| 35 | `049186a8` | 2026-11-06 | Pin reviewed validation-tool security corrections |
| 36 | `a40c4b08` | 2026-11-06 | Preserve native session attribution across routed providers |
| 37 | `e5338c8d` | 2026-11-06 | Record routed quality and dependency validation results |
| 38 | `9c28014d` | 2026-11-06 | Make quota polling boundary tests deterministic |
| 39 | `f99d0e1e` | 2026-11-06 | Count inclusive output once in Antigravity quota fallback |
| 40 | `4fd86ab7` | 2026-11-06 | Isolate Antigravity quota caches by complete credential identity |
| 41 | `a4b1ba20` | 2026-11-06 | Preserve source security overrides in published installations |
| 42 | `afeb9f0f` | 2026-11-06 | Exercise published overrides with real isolated npm installations |
| 43 | `d5b932ca` | 2026-11-06 | Resolve the publication fixture path in its runner step |
| 44 | `6064d077` | 2026-11-06 | Install the published runtime at its own locked package root |
| 45 | `05966fd4` | 2026-11-06 | Use an unreserved binding in the packaged encryption regression |
| 46 | `2587ac9b` | 2026-11-06 | Record validated publication flow and routed audit limits |
| 47 | `810c4b9b` | 2026-11-08 | Fix Claude model IDs across settings and Agent Bridge |
| 48 | `dbb755e6` | 2026-11-08 | Align Opus regression with native model preservation policy |
| 49 | `9bb94782` | 2026-11-08 | Preserve settings types and validate fixture contracts early |
| 50 | `b12e3741` | 2026-11-08 | Use an explicit project for the settings type contract |
| 51 | `498b55d9` | 2026-11-10 | Inspect the v3.8.53 overlay port without modifying application source |
| 52 | `a8057aa7` | 2026-11-10 | Port native customizations to v3.8.53 and add Fable 5.2 support |
| 53 | `f9f277b7` | 2026-11-10 | Validate the v3.8.53 port with versioned native and security gates |
| 54 | `464fb08a` | 2026-11-10 | Correct v3.8.53 compatibility failures and preserve Fable thinking metadata |
| 55 | `f437d69c` | 2026-11-10 | Keep foreign signature cleanup compatible with Fable native prefixes |
| 56 | `e86ee1d8` | 2026-11-10 | Preserve native prefix and HTTP attempt identity through dispatch |
| 57 | `8e531f6a` | 2026-11-10 | Isolate fixture network transports and align checks with released schema |
| 58 | `b0f271fa` | 2026-11-10 | Keep native Claude fast speed in persisted usage history |
| 59 | `10b61dd6` | 2026-11-10 | Record v3.8.53 source checkpoint and separate inherited type budget |
| 60 | `381b2c46` | 2026-11-10 | Record validated v3.8.53 source and held build handoff |
| 61 | `7f4efcc5` | 2026-11-10 | test: preserve explicit Bridge mappings alongside inherited native defaults |
| 62 | `c47d04ed` | 2026-11-10 | fix: disable source workspace discovery in published installations |
| 63 | `99894663` | 2026-11-10 | release: validate v3.8.53 and Fable 5.2 on the live native gateway |
| 64 | `9c5e550c` | 2026-11-11 | Isolate Claude Terminal routing and restore the Fable model selector |
| 65 | `d6989065` | 2026-11-11 | Clarify Terminal routing controls and verify mode changes without store writes |
| 66 | `ee12e20f` | 2026-11-11 | Keep native model choices isolated and make Terminal reset disable routing |
| 67 | `497f5aca` | 2026-11-11 | Normalize explicit Terminal model IDs and align profile control formatting |
| 68 | `11942fc8` | 2026-11-11 | Authenticate each Terminal tunnel before forwarding connections |
| 69 | `6cb2f270` | 2026-11-11 | Remove unused catch bindings and lint Terminal profile changes early |
| 70 | `1ce3eaee` | 2026-11-11 | Align Terminal tunnel authentication source formatting |
| 71 | `7d2bff0a` | 2026-11-11 | Close established Terminal tunnels without injecting HTTP errors into TLS |
| 72 | `2d54a067` | 2026-11-11 | Cover both write paths in the established TLS tunnel regression |
| 73 | `3cb8a1d9` | 2026-11-11 | Record validated Terminal routing fixes and remaining resource gates |
| 74 | `929061f3` | 2026-11-11 | Format the publication fixture for normal release hooks |
| 75 | `b812a02a` | 2026-11-11 | Preserve the accepted Terminal release and compact rollback backups |
| 76 | `a504489e` | 2026-11-11 | Record deferred startup checks and live availability limits |
| 77 | `e58701f6` | 2026-11-12 | Document Fable 5.2 in VS Code and preserve routing boundaries |
| 78 | `7ea44dc0` | 2026-11-12 | Connect VS Code launches to the existing Claude routing switch |
| 79 | `e14afe93` | 2026-11-12 | Include compressed backup helpers in the isolated build-gate fixture |
| 80 | `99d077cb` | 2026-11-12 | Finalize the VS Code installation receipt after settings activation |
| 81 | `b45f601c` | 2026-11-12 | Record installed VS Code routing and preserved configuration |
| 82 | `62af87cd` | 2026-11-16 | Record core queue recovery and remaining latency limits |
| 83 | `6d926fdd` | 2026-11-18 | Support GPT 6.2 and Gemini 4 model discovery and adapters |
| 84 | `c2c9ca66` | 2026-11-18 | Preserve explicit Gemini levels and refresh client version fixtures |
| 85 | `df9931ff` | 2026-11-18 | Keep frontier model specifications and translated requests aligned |
| 86 | `255456a4` | 2026-11-18 | Fix dashboard provider identifier type checking |
| 87 | `7737c7e5` | 2026-11-18 | Pass the explicit stream mode in the Gemini translator regression |
| 88 | `25dcf7e7` | 2026-11-18 | Record accepted model catalog validation and hold the live build |
| 89 | `678be3b0` | 2026-11-18 | docs: record v3.8.54 release inspection and build gates |
| 90 | `d6c1a802` | 2026-11-18 | feat: port Nexa compatibility fixes to v3.8.54 candidate |
| 91 | `b8539dda` | 2026-11-18 | test: validate v3.8.54 port and preserve resolved dependency evidence |
| 92 | `1b0fe590` | 2026-11-18 | ci: preserve independent release checks after compiler failure |
| 93 | `25d3fa36` | 2026-11-18 | Guard repeated extglob parsing in packaged dependencies |
| 94 | `fe919d82` | 2026-11-18 | Build sealed release after exact-source compatibility gates |
| 95 | `49cc9b44` | 2026-11-18 | Resolve runner cache directory during step execution |
| 96 | `cf4819a9` | 2026-11-18 | Preserve native cache continuity and metering across v3.8.54 |
| 97 | `d202c8b7` | 2026-11-18 | Verify upstream cache and native accounting contracts |
| 98 | `b3a33727` | 2026-11-18 | Require exact-source upstream contracts before packaging |
| 99 | `8efd13ba` | 2026-11-18 | Preserve streamed cache receipts and account catalog exclusions |
| 100 | `0c4e5a11` | 2026-11-18 | Separate retained cache receipts from billable TTL evidence |
| 101 | `25fdd5e5` | 2026-11-18 | Record the approved v3.8.54 inherited typecheck ceiling |
| 102 | `9c7372d9` | 2026-11-18 | Allow fresh postinstall staging before the production build |
| 103 | `1d7d0185` | 2026-11-18 | Keep installed app inspection out of browser import graphs |
| 104 | `7a633219` | 2026-11-18 | Install locked plugin build dependencies before production packaging |
| 105 | `d1c1674b` | 2026-11-18 | Record full v3.8.54 build acceptance and remaining Mac gates |
| 106 | `40d6960b` | 2026-11-18 | Preserve existing logs during startup and honor disabled maintenance |
| 107 | `4cb3844e` | 2026-11-18 | Keep the complete canonical overlay manifest during retention validation |
| 108 | `994c883f` | 2026-11-18 | Provide a verified byte delta alongside the complete sealed package |
| 109 | `c95de4e5` | 2026-11-18 | Align native session affinity expectations with cache-continuity identities |
| 110 | `40306d68` | 2026-11-18 | Restore enabled Bridge startup and preserve bounded deployment safeguards |
| 111 | `363dedb2` | 2026-11-19 | Record v3.8.54 live acceptance and native recovery verification |
| 112 | `5e10d5f5` | 2026-11-19 | Document Antigravity catalog and connection exclusion checks |
| 113 | `f7429c17` | 2026-11-28 | Stop Google requests on account-level terms suspensions |
| 114 | `4c617791` | 2026-11-28 | Verify fixture connection identifiers before exercising provider probes |
| 115 | `424a4481` | 2026-12-03 | Preserve connection output limits and truncated Claude turns |
| 116 | `201cab76` | 2026-12-03 | Type the native bridge regression fixtures |
| 117 | `8390e2a6` | 2026-12-03 | Preserve Gemini tool choices, call identity and native stream terminals |
| 118 | `cd49121a` | 2026-12-03 | Preserve native Claude result semantics and identify request failures |
| 119 | `fc9d2e0d` | 2026-12-03 | Surface late Gemini errors in buffered tool responses |
| 120 | `b9f8f53e` | 2026-12-03 | Complete cross-provider tool and error handling for native Claude clients |
| 121 | `52818152` | 2026-12-03 | Let slow bridge status reads complete and bound dashboard startup |
| 122 | `aafc30ad` | 2026-12-03 | Reject unsupported tool constraints on translated Claude requests |
| 123 | `2f109868` | 2026-12-03 | Honor selected model context and output limits across Claude routes |
| 124 | `b3ca389d` | 2026-12-03 | Fix semantic errors across the Agent Bridge dependency tree |
| 125 | `cf419dcd` | 2026-12-03 | Narrow the final Kiro user turn in both compiler modes |
| 126 | `f9d76f74` | 2026-12-04 | Report interrupted Gemini agents and reduce large request stalls |
| 127 | `c5a4208c` | 2026-12-04 | Preserve stringify overloads in the request accounting regression test |
| 128 | `d04c8255` | 2026-12-04 | Price Antigravity Gemini 4 models and preserve existing rate overrides |
| 129 | `2c683c35` | 2026-12-04 | Bound silent Claude requests and stop buffered timeout replays |
| 130 | `5b07d60d` | 2026-12-04 | Preserve tool identity and terminal outcomes across model routes |
| 131 | `6f4278bc` | 2026-12-04 | Preflight overlay releases and restore only verified files |
| 132 | `49ec0e60` | 2026-12-04 | Bound stalled model turns and keep the router responsive under load |
| 133 | `e810ce8e` | 2026-12-04 | Verify bridge timeouts and bounded capture in the release fixtures |
| 134 | `999eeb61` | 2026-12-04 | Verify token counting with inlined credential options |
| 135 | `0c17f215` | 2026-12-04 | Pin corrected runtime and plugin dependencies for the local release |
| 136 | `a764b533` | 2026-12-04 | Stop only the owned native build group when process sampling times out |
| 137 | `4605c135` | 2026-12-04 | Align production route, dashboard and service type contracts |
| 138 | `23580c64` | 2026-12-04 | Normalize stored compression steps using the validated engine schema |
| 139 | `23ad8223` | 2026-12-04 | Narrow selected WebSocket credentials and verify music provider output |
| 140 | `52a5bf65` | 2026-12-04 | Enforce zero production diagnostics and stabilize local MCP checks |
| 141 | `4bb726c1` | 2026-12-04 | Keep Bridge state available when a local privilege probe cannot launch |
| 142 | `acca4916` | 2026-12-04 | Verify Terminal routing controls with the current dashboard labels |
| 143 | `d997eae3` | 2026-12-04 | Align provider, quota, catalog and migration behavior across the local regression suites |
| 144 | `e318f21a` | 2026-12-04 | Keep quota observations and trusted media recursion consistent across requests |
| 145 | `464ba1e3` | 2026-12-04 | Isolate model release fixtures and exercise the CLI health probe |
| 146 | `46a4acfb` | 2026-12-04 | Make UI kit sync portable and isolate CLI and quota fixtures |
| 147 | `96b6ca59` | 2026-12-04 | Validate quota log rows and preserve profile and workflow behavior across platforms |
| 148 | `c45006ef` | 2026-12-04 | Preserve exclusive translation locks on macOS and verify OCR cache accounting |
| 149 | `65663803` | 2026-12-04 | Honor discovered reasoning tiers and configured tariffs and verify historical upgrades offline |
| 150 | `c545be95` | 2026-12-04 | Preserve bridge stream failures and consistent local process and backup handling |
| 151 | `a4255ce0` | 2026-12-04 | Preserve hosted search restrictions and verify migrated billing and local check commands |
| 152 | `17566213` | 2026-12-04 | Honor provider reasoning capabilities and preserve valid proxy assignments across refreshes |
| 153 | `636ff29c` | 2026-12-04 | Verify installed model metadata and empty terminal profiles under isolated settings |
| 154 | `31e8d049` | 2026-12-04 | Stabilize offline package, catalog, database and dashboard regression tests |
| 155 | `279cd1e5` | 2026-12-04 | Drain deferred dashboard focus cleanup before disposing the test window |
| 156 | `60a5cda0` | 2026-12-04 | Scope traffic opened from an agent card and verify native tool continuity |
| 157 | `e90b455a` | 2026-12-05 | Verify cancelled process groups on Darwin and cover local traffic replay |
| 158 | `99dad4e7` | 2026-12-05 | Exercise Agent Bridge and Inspector through the native HTTP server |
| 159 | `a9fa0d0b` | 2026-12-05 | Include CommonJS recovery and timeout tests in the Agent Bridge release check |
| 160 | `8f0559c3` | 2026-12-05 | Verify the current embedded service route restrictions in the local release check |
| 161 | `a3d89a43` | 2026-12-05 | Recover direct HTTP/2 transport and bound large Claude Code startup waits |
| 162 | `406a91ab` | 2026-12-05 | Resolve linked workspaces before writing upgrade reports |
| 163 | `b43edefd` | 2026-12-05 | Stop rerouting generation requests after an unconfirmed delivery |
| 164 | `3ec89ebb` | 2026-12-05 | Preserve native thread recovery details in buffered errors |
| 165 | `3b24b1d7` | 2026-12-05 | Exercise every failed readiness probe without scheduler-dependent sleeps |
| 166 | `b0828b96` | 2026-12-05 | Preserve queued replies under event loop pressure and avoid native Messages stream resets |
| 167 | `cc001f0c` | 2026-12-05 | Honor queued response headers in the direct transport watchdog |
| 168 | `8bf4e107` | 2026-12-05 | Keep the stream log ID available while waiting for the first provider response |
| 169 | `6646f567` | 2026-12-05 | Read current quota windows without sorting historical snapshots |
| 170 | `c155080b` | 2026-12-05 | Check log navigation and privacy settings against the current dashboard |
| 171 | `b5ac6c6d` | 2026-12-05 | Keep the verified multipart buffer when applying the overlay |
| 172 | `ece31834` | 2026-12-05 | Derive the release facts migration count with the README mirrors (live router build) |
| 173 | `0ede7f0c` | 2026-12-06 | Keep local queue time out of large native Claude prefill waits (live Bridge) |
| 174 | `f63d30dd` | 2026-12-06 | Preserve admitted Claude Bridge body size for startup deadlines |
| 175 | `33fa4407` | 2026-12-06 | Start the OmniRoute services at app priority and add database compaction |
