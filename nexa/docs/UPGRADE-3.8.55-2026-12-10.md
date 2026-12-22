# Upgrade to upstream v3.8.55 (2026-12-10)

The overlay now sits on the published tag `v3.8.55`, commit `07315b10ac3293c54187b125a8041b097937bd19`
(142 upstream commits after v3.8.54; 12,499 files changed; Next 16.4.6; better-sqlite3 13; 29 new migrations).
This note records how the port was done, what was measured and what is left open. The live release has its own
receipt under `reports/`.

## Method

1. Measured every patch against the new tag: of 789 patch files 609 applied as they were, 46 with relaxed
   context, 115 did not apply, 4 were already upstream, 2 targets had moved, 13 were retired.
2. Three-way merge of "v3.8.54 with the overlay applied" against v3.8.55 (merge base v3.8.54). 111 patched files
   (214 hunks) needed a hand merge. Six workers resolved them by area under one written rule: every upstream
   change and every overlay behaviour stays; an unclear case is handed back, never guessed. None was handed back.
3. The dependency lock was built again from upstream's v3.8.55 lock and the merged `package.json`. Exact pins
   that had fallen behind upstream were raised to upstream's version (zod 4.6.7, cross-spawn 7.1.2, joi 18.3.2,
   qs 6.17.0); the stale `engine.io 6.6.10` override gave way to upstream's `^6.6.12`. No package is older than
   in upstream's lock.
4. All patches were cut again from the merged tree (`git diff --full-index <tag> -- <target>`).
5. The new overlay was applied to a clean checkout of the tag and compared with the merged tree: the source is
   byte-identical (only the README migration counts that `apply` writes differ).

## What the tests found that the merge did not show

Conflict-free merges hid real faults. Each was found by a test or by the type check and fixed:

- `CLAUDE_FABLE_5_2_PRICING` declared twice (upstream now ships Fable 5.2): one shared file failed to load and
  took 78 test files with it. The overlay's entry (with the 5 minute and 1 hour cache-write prices) is kept.
- `src/lib/guardrails/visionBridgeHelpers.ts`: a duplicate import and a duplicate self-hop header assignment.
- `open-sse/utils/proxyDispatcherCache.ts`: `directHttp1CacheKey` had landed inside a comment.
- `src/sse/handlers/chat.ts`: upstream's `const effectiveAllowedConnections` is reassigned by the overlay's native
  Thread block (`TypeError: Assignment to constant variable` on a Thread replay); and the call to upstream's
  `noteAccountFallback` survived while its definition did not (`ReferenceError` on a pre-response timeout).
- Code that upstream moved: the "recent minute" usage query now lives in `src/lib/db/usageRecentStats.ts` and had
  lost the overlay's long-context bucket and 5m/1h cache-write columns; `StreamCompletePayload` moved to
  `open-sse/utils/streamCompletePayload.ts` and had lost `nativeSuggestionSilence`; each feature flag now has its
  own file. These are new patches.
- `open-sse/services/antigravityVersion.ts`: upstream's new env override read `process.env` in a browser bundle.
- `open-sse/services/thinkingBudget.ts`: upstream's new native Gemini 4 resolver bypassed the overlay's Argon
  "include_thoughts false" opt-out.

## Results

| Check | Result |
| --- | --- |
| `nexa/apply.mjs --check` on the clean tag | 765 patches and 218 additions compatible |
| Overlay regression tests (126 files) | 858 of 858 pass |
| Upstream tests the overlay patches (175 files) | 2,453 of 2,464 pass, 6 skipped, 5 fail for reasons outside the port (below) |
| Full-scope `tsc --noEmit` | pristine 8,974, port 8,624, added diagnostic identities 0 |
| `nexa/tests/*.test.mjs` | 89 of 90 (one needs TypeScript from a source checkout) |
| `nexa/deploy/*.test.mjs` | 128 of 131 (three in `smoke-api-key.test.mjs`, unchanged since before this port) |

To reach zero added type diagnostics, nine overlay type annotations that upstream's own new tests no longer satisfy
went back to upstream's looser types (translator result arrays, `CompressionPipelineStep`, `translateRequest`
parameters, two `chatCore` annotations and four smaller ones). Runtime behaviour is unchanged.

## Retired patches (32)

19 more patches are retired with proof (patch hash and the upstream blob at the new tag): the three-way merge
leaves their targets equal to upstream, so the fix is in the released file. The registry now accepts the
characters real target paths use (`@scope`, `(group)`, `[param]`) in a patch file name; names still cannot contain
a path separator. The 13 earlier retirements were carried to the new tag with their upstream blobs updated; their
retained regressions pass.

## Policy and deployment changes

- `nexa/config/compression-disabled.json` lists upstream's new `lean-ctx` engine as disabled, so the
  compression-off policy stays complete.
- `bin/cli/utils/dependencySecurity.mjs` is reviewed for 3.8.55: the lock installs the same picomatch 4.0.7 and
  2.3.2 that `dependencyFixes.json` hash-verifies.
- v3.8.55 turns unsigned Gemini tool history into context text for Gemini 4 thinking models unless
  `ANTIGRAVITY_ALLOW_SIGNATURE_BYPASS=1` (upstream #21395). The service plist sets that variable to keep the
  behaviour the overlay had on v3.8.54.
- `tests/unit/claude-fable-5-2.test.ts` is now upstream's file; the overlay's test of the same name is
  `tests/unit/nexa-claude-fable-5-2.test.ts`.

## Open: upstream and the overlay disagree on a model fact

The overlay's value is kept in each case, which makes these upstream tests fail. The owner decides which is true:

- `tests/unit/gpt62-openai-codex.test.ts` (3): GPT 6.2 Codex context 500K and 272K and a price, against the
  overlay's 872K and its 6.2 prices.
- `tests/unit/gemini-4-carbon-registry.test.ts` (9): gemini-4-carbon billing 2/10 and a 65,536 output cap, against
  the overlay's 4/0.2/20 estimate and 32,768.
- `tests/unit/gemini-4-native-tier-defaults.test.ts` (1): "budget_tokens 0 means level low", against the overlay's
  "no numeric budget, zero included, keeps the native default".
- Claude Web lists Fable 5.2 first in the overlay; upstream keeps 5.1 (the merged test follows the overlay).

## Not caused by the port

Two vitest files run under `node:test` in the patched-test list and pass under vitest; three
`chatgpt-web-codex` cases are blocked by the fixture socket guard on a Unix socket path; one
`image-generation-route` case fails on the pristine tag too.

## Not done

- The version-named workflows (v3.8.53, v3.8.54) still pin their own versions; the three that run on `main` were
  moved on 2026-12-11 (see "CI workflows" below).
- The whole upstream unit suite was not run, only the overlay's tests and the upstream tests the overlay patches.
- The type figures were measured on this Mac, not by the Linux CI job, and the new ceiling is not owner-accepted.
- The desktop shell was not rebuilt.

## Release (2026-12-11)

Commit `4dc6fa65` was built, packaged and promoted to the live service on 2026-12-11 00:13 (Asia/Dhaka);
the receipt is `reports/live-release-4dc6fa65-2026-12-11.json`.

- Build: the first attempt was stopped by the budget guard on a monitor probe timeout under load from other
  sessions. The owner then removed the budget rules (start at 10 GiB free, build slowly, nothing stops a
  running build); the second run passed the Next build (680 pages) and stopped in `build:cli` because the job
  ran npm offline and the opencode plugin's own `npm ci` needs the registry; the third run resumed from
  `build:cli` with the cache preferred and finished.
- Package: Bridge package gate ok. Isolated install with the shipped lock (1,046 dependencies match), isolated
  smoke ok: 29 new migrations ran on a copy of the live database (243 to 272 rows in the migrations table) and
  one real `cc/claude-opus-5-5` inference answered.
- Promotion: 67 seconds without the service (the migrations ran on the 2 GB database), no rollback. After it:
  health 200, Bridge live gate ok, the three services at priority 31, 15 Claude Code mappings and 33 provider
  connections unchanged, `ANTIGRAVITY_ALLOW_SIGNATURE_BYPASS=1` in the service plist.
- The install's postinstall wrote a `.env` of template defaults into the installed package. No earlier
  runtime had one; it was removed from the live package so the settings sources stay the plist and the data
  directory. A future stage step should remove it before promotion.

Commits after `4dc6fa65` on this line are not in the live build: two Claude terminal fixes another session
had left staged in the source fork on 2026-12-10 (tunnel socket cap 32 to 256; native mode with no saved model
leaves `model` unset), already installed in the terminal launcher directory, and the build guard with the
owner's rule. The source fork was not moved to v3.8.55 because that staged work is still in it.

## CI workflows (2026-12-11)

The three workflows that run on pushes to `main` (dependency security, model catalog compatibility, native
reliability) fetched upstream v3.8.53 and had been red since the overlay moved to v3.8.54. They now fetch
`07315b10ac3293c54187b125a8041b097937bd19`. Every step that a Mac can reproduce was run on Node 24.15.0
against that commit; Node 26 and the Linux runner are not covered by that.

What had to change with the pin:

- Full TypeScript gates: heap 6144 to 10240 MiB. Pristine v3.8.55 runs out of memory at 6144 and peaks at
  8.5 GB. Measured: pristine 8,967 diagnostics, applied 8,618 (ceiling 8,624), added identities 0.
- `startup-data-retention.test.mjs` needs an applied source tree, so it left the first tooling step and runs
  in the production tooling step with `NEXA_SOURCE_ROOT`.
- New test inputs: `nexa/tests/fixtures/dependency-targets-v3.8.55.json` (derived from the lock: every
  dependency and override the overlay changes against pristine) and `claude-fable-5-2-v3.8.55.patch`. Upstream
  now ships the Fable 5.2 base, so the red baseline is the overlay's own Fable 5.2 additions removed.
- The stand-alone settings type contract got the repository's path aliases, which v3.8.55 `claudeCliConfig.ts`
  imports through.
- Lint: two unused types left by overlay patches (`ChatApiKeyInfo` in `chatCore.ts`, the annotation of
  `processPII` in `inputSanitizer.ts`) and four suppression entries the overlay's own test patches had made
  stale. Type-only and test-only; no runtime line differs from build `4dc6fa65`.
- Two overlay tests followed upstream: the analytics route test turns off upstream's new response cache, and
  the cost refresh test finds the quota field by its label (upstream's number field is a text input now).
- `tests/unit/stream-utils.test.ts`, one assertion: for a Claude provider the overlay keeps the native usage
  receipt in the call-log payload, upstream stores the Chat projection. The client body total is the same in
  both trees. The overlay patches that assertion (a fifth intended difference, beside the four model facts).
- Formatting of five files committed between 2026-12-04 and 2026-12-06.

First run on the GitHub runner (branch `ci/v3.8.55-workflows`, commit `1065dc60`, Node 26.7.0 and 24.15.0):
dependency security and model catalog compatibility passed whole; native reliability passed every gate except
`dependency_security` and `compatibility`. The runner's times: pristine compile 372 s, applied compile 335 s,
lint 225 s. What `compatibility` showed there, and the fix for each:

- Seven CLI tests stopped at "Required dependency remediation is absent": the workflow installed with
  `npm ci --ignore-scripts` and never applied the picomatch remediation the build applies. The prepare step now
  runs `node bin/cli/utils/dependencySecurity.mjs --apply` after the install, as the build does.
- The suite ran into the runner script's 6 minute limit at about test 2,100 of 3,000 (v3.8.55 brought more
  files). The limit is 15 minutes and the step's 20.
- The three `chatgpt-web-codex` cases fail on Linux too: the test network guard read a Unix socket path as a
  port. The guard now lets a local socket path or named pipe through (it cannot leave the machine) and a test
  covers it; a port given as text is still blocked.

Second run (commit `93e4bc0b`): the suite ran whole in 566 s, 3,227 tests, 3,223 passed, none failed. The step
still ended red because the effort coverage check allowed no skipped test, and four upstream tests skip on the
runner: three need Bun's SQLite, one is for macOS only. Inside the whole suite the check now accepts a skip
only for those two named reasons and requires every skipped test to be listed; the effort suite on its own
still accepts none.

The one gate left red after that, `dependency_security`, was right: `npm audit` reported protobufjs 7.6.5
(moderate, GHSA-vr58-973w-rrxh and GHSA-85hq-9rm8-3w8q, range `<=7.6.5`). Pristine v3.8.55 pins it through
its own override, so build `4dc6fa65` ships it.

## protobufjs 7.6.6 (2026-12-11)

The overlay raises upstream's `protobufjs` override from `^7.6.5` to `^7.6.6` (the 7.x release that leaves the
advisory range, published 2026-08-27) and locks 7.6.6. The lock changes in one entry only: version, tarball
and integrity; its dependencies, engines and licence are the same as 7.6.5. The override is recorded in
`nexa/tests/fixtures/dependency-targets-v3.8.55.json`, and the dependency graph check allows 7.6.6 only.

Checked on a fresh pristine tree: the lock preparation leaves the lock byte-identical, the production audit
goes from 1 moderate to 0, an install from the lock leaves no 7.6.5 anywhere in the tree, the installed
graph check that was red passes, and a protobuf encode and decode round trip passes. In production the
package comes in through `@huggingface/transformers` (onnxruntime-web); the application's own source does
not import it. The 11 high findings in the full audit are in development tools and were there before this
change. A running service gets 7.6.6 with its next build.

With that gate green the runner reached the receipt step for the first time on this base. It keeps its own
list of tests that may skip, by name; the four platform skips of the whole suite are now on it and are
recorded in the receipt as not validated.

## cron-parser, parse5 and semver (2026-12-22)

Three advisories published after the last green run turned `dependency_security` red again on an unchanged
lock: cron-parser `<=5.10.0` (GHSA-r9w7-75q6-r884, moderate), parse5 `>=7.0.0 <8.1.1` (GHSA-wp8c-jm64-5g84,
high, also reached through hast-util-raw 8.0.0 to 9.1.1) and semver `>=7.0.0 <7.8.6` (GHSA-rfgr-cjwv-66j6,
moderate). All three are denial of service by a crafted input.

| Package | Before | After | How |
| --- | --- | --- | --- |
| cron-parser | `^5.10.0`, locked 5.10.0 | 5.10.7 | direct dependency, pinned |
| parse5 | `^8.0.1`, locked 8.0.1 | 8.1.1 | direct dependency, pinned |
| hast-util-raw | locked 9.1.0 with its own parse5 7.3.0 | 9.2.2 | new override; it now uses the root parse5 |
| semver 7.x | locked 7.7.4 to 7.8.5 in 24 places | 7.8.6 | new override `semver@7` |

cron-parser 5.11.0 exists but was two days old on the day of this change, so the newest 5.10 patch release is
used. parse5 8.1.1 depends on entities 9, so the lock gains one package, `parse5/node_modules/entities`
9.0.0, and loses the two that hast-util-raw 9.1.0 carried (parse5 7.3.0 and entities 6.0.1). The root
semver 6.3.1 is a development dependency outside the advisory range and is unchanged. The targets file
records the two pins and the two overrides, and the dependency graph check now allows cron-parser 5.10.7,
hast-util-raw 9.2.2, parse5 5.1.1, 6.0.1 and 8.1.1 (the two old ones belong to cli-highlight and are outside
the advisory range) and semver 6.3.1 and 7.8.6 only.

Checked on a fresh pristine tree: the lock preparation leaves the lock byte-identical and the production
audit goes from 4 findings (2 high, 2 moderate) to 0. In the application's own source cron-parser is used by
the job registry and parse5 by the HTML rewriter, the DuckDuckGo challenge reader and two check scripts; the
59 unit test files that touch them give the same result on the old and the new versions. The full audit
still reports findings in development tools only; they are not part of this gate.
