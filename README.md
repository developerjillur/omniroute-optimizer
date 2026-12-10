# omniroute-optimizer

Jillur Rahman / NexaLance-এর OmniRoute optimization ও fixing overlay। OmniRoute-এর pristine upstream source অপরিবর্তিত রেখে custom পরিবর্তনগুলো `nexa/` folder-এ রাখা হয়েছে।

## v3.8.55 upgrade (২০২৬-১২-১০)

Overlay এখন upstream `v3.8.55`-এর (`07315b10`) উপর। 789টি patch-এর 111টি target file-এ (214টি অংশ) three-way
merge হাতে মেলানো হয়েছে; এখন 765টি active patch ও 218টি নতুন file পরিষ্কার tag-এ বসে, এবং 32টি patch প্রমাণসহ
retired (upstream নিজেই সেই fix এনেছে)। Overlay-এর নিজস্ব regression test 858টির 858টি পাস; full-scope
TypeScript-এ pristine 8,974, port 8,624, নতুন diagnostic 0। Conflict ছাড়া মিলে যাওয়া file-এ লুকিয়ে থাকা ছয়টি আসল
ত্রুটি test ও type check ধরেছে এবং সেগুলো ঠিক করা হয়েছে। চারটি model তথ্যে upstream ও overlay ভিন্ন; overlay-এর মান
রাখা হয়েছে এবং owner-এর সিদ্ধান্তের জন্য তালিকাভুক্ত। CI workflow এখনো নতুন tag-এ আনা হয়নি।
[পূর্ণ বিবরণ](nexa/docs/UPGRADE-3.8.55-2026-12-10.md)।

## Service priority ও database maintenance (২০২৬-১২-০৬)

Claude session-এ বারবার `Server error`-এর একটি মূল কারণ ছিল launchd-এর default: `ProcessType`
ছাড়া job priority 20-তে চলে (app চলে 31-এ), তাই CPU চাপে single-threaded router একটি core-এর প্রায়
দশ ভাগের এক ভাগ পেত। এখন overlay-এর প্রতিটি plist template `ProcessType = Interactive` লেখে, এবং
template থেকে key হারালে regression test ব্যর্থ হয়। একই 84-thread চাপে 15 সেকেন্ডে কাজ 63 থেকে 1,484,
health p50 336 ms থেকে 3 ms। Database trim ও compaction tool `storage.sqlite`-কে 4,184 MiB থেকে
1,952 MiB করেছে। একই রাতে (23:51) overlay `9618d39c` নতুন build হিসেবে live হয়েছে: build peak 7,320 MiB, isolated smoke
(আসল `cc/claude-opus-5-5` request সহ) ও Bridge package gate PASS, service প্রায় 8 সেকেন্ড বন্ধ ছিল, rollback লাগেনি,
15টি native mapping অক্ষত। App-এর TypeScript unit suite ও full typecheck এই release-এ চালানো হয়নি।
[Release receipt](reports/live-release-9618d39c-2026-12-06.json)।
[বিস্তারিত ও পরিমাপ](nexa/docs/SERVICE-PRIORITY-AND-DB-MAINTENANCE-2026-12-06.md) এবং
[ব্যবহার](nexa/deploy/README.md#service-priority-and-database-maintenance)।

## v3.8.54 compatibility inspection — ২০২৬-১১-১৮

নতুন stable release `v3.8.54`-এ 36টি source overlap মেলানো হয়েছে; dependency lock
পুনর্গঠন ও functional validation বাকি। Candidate-এ 233টি active patch ও 146টি
নতুন file আছে। দুইটি পুরোনো facade patch exact hashes-সহ সংরক্ষিত; তাদের
fixes নতুন upstream helper-এ আছে। এটি source acceptance নয়। Full build/live
update এখনও হয়নি; live package `v3.8.53`। নতুন models-এর আগের validated source
ও customization সংরক্ষিত। [Upgrade note](nexa/docs/UPGRADE-3.8.54-2026-11-18.md) ও
[inspection receipt](reports/v3.8.54-inspection-2026-11-18.json)-এ exact release,
compatibility blockers, resource measurement এবং পরের gates আছে।

## Live recovery — ২০২৬-১১-১৬

Core listener-এর connection queue `121/128` জমে `ERR_EMPTY_RESPONSE` হচ্ছিল।
Graceful core recovery-এর পরে existing Chrome tab-এ quota dashboard খুলেছে;
certificate-verified IPv4/IPv6 HTTPS ও core/page check ৫/৫ HTTP `200`। Package,
configuration ও user apps অক্ষত; নতুন build হয়নি। কিছু response এখনও ধীর,
তাই sustained performance acceptance খোলা আছে। [Incident note](nexa/docs/LIVE-AVAILABILITY-2026-11-16.md)
ও [receipt](reports/live-availability-2026-11-16.json)-এ recovery ও সীমা আছে।

## VS Code Fable 5.2 — ২০২৬-১১-১২

Official extension `2.1.322`-এর আসল picker-এ explicit `claude-fable-5-2` entry
দেখা গেছে। Installed VS Code process wrapper এখন Terminal-এর একই switch পড়ে:
Off-এ Claude subscription, On-এ OmniRoute। বর্তমান Off default ও native app-এর
Bridge অক্ষত; চলমান conversation-এর route পাল্টানো হয়নি। দুই Node runtime-এ
২৪/২৪ regression এবং installed official CLI-এর authentication metadata যাচাই
পাস; gateway model catalog-এ Fable 5.2 আছে। Core rebuild বা restart লাগেনি।
[VS Code note](nexa/docs/VSCODE-FABLE-5.2-2026-11-12.md) ও
[receipt](reports/vscode-fable-2026-11-12.json)-এ routing boundary, পাশাপাশি থাকা
legacy alias row, installation backup ও নতুন generation না চালানোর সীমা আছে।

## Live availability follow-up — ২০২৬-১১-১১

Release-এর পর intermittent core/HTTPS timeout পাওয়া গেছে। Existing deferred DB
health-check flag চালু করে প্রায় ৫ GB database-এর startup integrity scan মূল
server thread থেকে packaged worker-এ সরানো হয়েছে; full check skip করা হয়নি।
পরের পাঁচটি HTTPS/core/page check `200`, তবে আগের short-deadline windows পুরো
পাস করেনি। Busy host-এ runtime tokenizer/statistics contention এখনও follow-up;
এই incident-এর permanent recovery দাবি করা হচ্ছে না। Package, routes, accounts,
shared settings ও root ingress অক্ষত। [Incident note](nexa/docs/LIVE-AVAILABILITY-2026-11-11.md)
ও [receipt](reports/live-availability-2026-11-11.json)-এ evidence ও বাকি gates আছে।

## Claude Terminal routing ও Fable 5.2 — ২০২৬-১১-১১ live release

বর্তমান local release **v3.8.53 / `1a615fd6`**। CLI Code-এর Fable field-এ
`claude-fable-5-2` ফিরেছে। Managed launcher দিয়ে নতুন Terminal session-এ Off হলে
নিজের native Claude login, On হলে OmniRoute profile ব্যবহৃত হয়; native app-এর
Agent Bridge ও shared settings অপরিবর্তিত। মালিকের স্বাভাবিক CLI login-এর পরে
official CLI `2.1.322` দিয়ে native Off ও gateway On—দুই পথেই Fable 5.2 fresh
foreground request পাস করেছে। Live routing flag পরিবর্তন করে পরীক্ষা করা হয়নি।

Full production build, exact installed-publication lock, isolated package smoke,
trusted IPv4/IPv6 HTTPS/core health, live native Fable SSE ও Bridge TLS readiness
পাস। Isolated এবং live root/dist dependency audit-এ finding 0; 1036 installed
root dependency publication lock-এর সঙ্গে মেলে। Accounts, keys, mappings,
settings, history, startup definitions, hosts ও certificates সংরক্ষিত।

Compiled runtime code-এর [পূর্ণ source CI](https://github.com/developerjillur/omniroute-optimizer/actions/runs/43002575950)-তে
28 required gate পাস। Completed TypeScript `7313 ≤ 7314`, new diagnostic identity
0; inherited backlog শূন্য নয়। সীমিত scratch space-এ checksum-verified compressed
stopped-database rollback snapshot নেওয়া হয়েছে; নতুন backup helpers-এর পাঁচটি
SQLite regression পাস। Code/data বা পুরোনো T7 file মুছতে হয়নি।

[Release receipt](reports/native-release-2026-11-11.json) ও
[Terminal routing note](nexa/docs/CLAUDE-TERMINAL-PROFILES-2026-11-11.md)-এ exact
source/artifact identity, preserved rollback, earlier interrupted runs ও acceptance
limits আছে। Existing chat replay, detached supervisor lifecycle, নতুন package-এর
OS reboot এবং সব model-এর output-quality parity এই smoke acceptance-এর অংশ নয়।

## ঐতিহাসিক v3.8.53 ও Fable 5.2 — ২০২৬-১১-১০

Released base `191dce8d534ceb56c28a08e71381284a9a87838f`-এ আগের Nexa customization port এবং `claude-fable-5-2` native routing/metadata source validation সম্পন্ন। Imported model, explicit mappings ও owner-selected defaults অক্ষত। Native signed prefix, selected effort, tool payload, refusal, Thread continuity, HTTP-attempt identity এবং standard/fast cache pricing সংরক্ষণ করা হয়েছে।

[`7f4efcc`-এর পূর্ণ source CI](https://github.com/developerjillur/omniroute-optimizer/actions/runs/42751361265)-এর ২৮টি required gate পাস: Fable ২২/২২, compatibility ১৩৬৩/১৩৬৩, stream ৩৯৬/৩৯৬ এবং Node 24 native ২৭৮/২৭৮। Full TypeScript `7314 ≤ 7314`; নতুন diagnostic identity `0`। এই inherited backlog শূন্য হওয়ার দাবি নয়।

২০২৬-১১-১০-এর অনুমোদিত full production build ও live promotion সম্পন্ন: **v3.8.53 / `f5f57a83`**। Isolated package-এ Fable 5.2 inference এবং live Agent Bridge দিয়ে certificate-verified native TLS stream পাস; actual model `claude-fable-5-2`, HTTP `200`, `end_turn` ও `message_stop` পাওয়া গেছে। Source-level Bridge ৬৯৭/৬৯৭ ও interface ৪১/৪১ local test পাস।

Fresh package-root install-এ ১০৩৬ dependency-এর version lock-এর সঙ্গে মিলেছে। Isolated ও live root/colocated dependency audit-এ সব severity মিলিয়ে finding `0`। Publication manifest-এর source workspace discovery বন্ধ করা হয়েছে; compiled asset bytes ও বাকি package members অক্ষত। Existing settings, account/key permission, mappings, history এবং startup/configuration paths সংরক্ষিত।

[Release receipt](reports/native-release-2026-11-10.json) ও [upgrade note](nexa/docs/FABLE-5.2-UPGRADE-3.8.53-2026-11-10.md)-এ exact artifact, source/package/live evidence ও limits আছে। Official app-এর চলমান session পরিচালনা, সব model-এর live matrix, output-quality parity এবং নতুন package নিয়ে macOS restart এই acceptance-এর অন্তর্ভুক্ত নয়। নিচের v3.8.52 release record ঐতিহাসিক।

## ঐতিহাসিক live release — ২০২৬-১১-০৬

২০২৬-১১-০৬-এর local gateway ছিল **v3.8.52 / `d6d071ef0`**। Full production build, isolated installed-package smoke ও ব্যবহারকারীর অনুমোদিত live promotion পাস। Certificate-verified IPv4/IPv6 HTTPS, quota/Agent Bridge dashboard assets, native TLS stream ও GPT buffered tool-only Messages response যাচাই হয়েছে। এরপর বাস্তব native request-এ পাওয়া readiness/parser mismatch ও advisor tool-model prefix leak scoped Bridge update দিয়ে সংশোধিত; ৪৬/৪৬ regression এবং দীর্ঘ request-সহ live recovery যাচাই হয়েছে। Existing runtime/data path, startup definitions, account/key permissions ও model mappings সংরক্ষিত।

Runtime source `9f3317269994273d95cab3efea4bda5bac6a86e3`; application integration `d6d071ef0b79ff00fba6c0ca7f7a54ce948bf0bc`। পরের documentation commit packaged runtime identity বদলায় না। [Release note](nexa/docs/RELEASE-3.8.52-2026-11-06.md) ও [public release receipt](reports/native-release-2026-11-06.json)-এ exact artifact, validation, preservation ও limits আছে। নতুন package দিয়ে macOS reboot এবং পূর্ণ দশ দিনের audit এখনও অসম্পূর্ণ; native hosted-feature parity দাবি করা হচ্ছে না।

## Routed quality ও usage — ২০২৬-১১-০৬

Self-service ও self-tracked provider total-এ inclusive cache/reasoning দ্বিতীয়বার যোগ হওয়ার সংশোধন এবং Responses request-এ সরবরাহ করা assistant phase সংরক্ষণের পরিবর্তন Nexa overlay-এ আছে। [Source note](nexa/docs/ROUTED-QUALITY-USAGE-2026-11-06.md) ও [validation contract](reports/routed-quality-usage-2026-11-06.json)-এ synthetic RED/green, transcript/tool fidelity এবং সীমা দেওয়া আছে। Model output quality, subscription allowance এবং gateway token display পৃথকভাবে যাচাই করতে হবে; এই source change নতুন live deployment বা Claude–GPT parity-এর দাবি নয়। ব্যক্তিগত session/log data এখানে প্রকাশিত হয় না।

Bridge recovery source `68dba2d734d169b57631464aa360a99c78a8cddb`-এর [পূর্ণ source CI](https://github.com/developerjillur/omniroute-optimizer/actions/runs/42149613611) পাস করেছে; full TypeScript ratchet `6510 ≤ 6529`, lint, docs ও দুই Node runtime-এর gate-সহ। পরবর্তী quality/usage source-এর জন্য তার নিজস্ব commit-specific checks প্রয়োজন।

## Canonical management — ২০২৬-১০-২৮

OmniRoute-এর Nexa fixes, regression tests, validation ও release evidence এখন এই repository থেকে পরিচালিত হবে। `nexa/`-ই custom source; pristine application base আলাদা isolated fixture-এ apply করে পরীক্ষা করা হয়। Live database, credentials, request bodies ও ব্যক্তিগত কথোপকথন এই repository-তে রাখা হয় না।

বর্তমান কাজ `nexalance` reference `72230a52a` থেকে আগের validated overlay updates এনেছে এবং native refusal/summary, Thread error classification ও bounded upstream DNS recovery সংশোধন করেছে। [বর্তমান audit receipt](reports/native-reliability-2026-10-28.json)-এ data coverage, যাচাই ও বাকি gates আলাদা আছে। [Native reliability CI](.github/workflows/native-reliability.yml) pinned application source ও synthetic fixtures ব্যবহার করে; ব্যক্তিগত runtime data প্রয়োজন হয় না। Accepted v3.8.51 source validation-এ Node 26-এর 712টি regression, production Node 24-এর 157টি native regression, core typecheck, full lint ও docs-all PASS; full TypeScript ratchet `5803 ≤ 5830`। বর্তমান source SHA-এর definitive ফল [PR #1-এর checks](https://github.com/developerjillur/omniroute-optimizer/pull/1) ও commit-specific CI receipt-এ আছে। ওই audit snapshot-এর পরে ২০২৬-১১-০৬-এর full build ও live promotion সম্পন্ন হয়েছে; বর্তমান ফল উপরের release record-এ আছে।

সব commit স্বাভাবিক Git hooks এবং Jillur Rahman-এর author/committer identity-তে হবে। `--no-verify` ব্যবহার করা হবে না। কোনো upstream repository-তে এই workflow push বা PR করে না।

## v3.8.52 source alignment — ২০২৬-১০-২৮

Stable upstream `ad6f33f66bda34eba98645d3bfdabbde294bc843`-এ source pin করা হয়েছে। [Port record](reports/v3.8.52-port.json)-এ আগের patch paths এবং নতুন helper owners আছে। ছয়টি historical patch মুছে ফেলা হয়নি; exact base/blob/patch hash মেলা সাপেক্ষে retired registry সেগুলো বাদ দেয়। Custom SQL `197/198`-এর path রেখে namespaced ledger identity ব্যবহার করা হয়েছে, যাতে upstream-এর একই numbered migration-ও প্রয়োগ হতে পারে।

এই version-এর source acceptance-এর জন্য exact commit-এর সব mandatory CI gate ও `native-validation.json` receipt প্রয়োজন। আগের 3.8.51 CI ফল নতুন version-এর acceptance নয়। [Upgrade note](nexa/docs/UPGRADE-3.8.52-2026-10-28.md)-এ native terminals, settings contract, migration ও compiler budget-এর নিয়ম এবং সীমা আছে। Source port-এর পরের full build, package installation ও live migration-এর যাচাইকৃত ফল ২০২৬-১১-০৬ release record-এ আছে।

## Historical handoff — ২০২৬-১০-১৭

সব handoff, setup guide, investigation, QA ও restore note [সম্পূর্ণ handoff index](docs/handoffs/README.md)-এ আছে। ৫১টি historical document-এর public copy, current handoff, migration verification এবং content-hash manifest এক জায়গায় পাওয়া যায়।

- [বর্তমান handoff](docs/handoffs/CURRENT-STATUS-2026-10-17.md): GPT/GLM/return-Claude focused CLI QA PASS; native Artifact automatic comment/reconnect QA এখনও অসম্পূর্ণ।
- [Disk migration verification](docs/handoffs/POST-MIGRATION-VERIFICATION-2026-10-17.md): নতুন boot disk-এ source/pristine/free-space/deploy-path checks এবং 59টি Node + 2টি database test PASS; একটি case স্পষ্টভাবে বাদ দেওয়া হয়েছিল। নতুন build বা deploy হয়নি।
- `omniroute-build-deployment` automation PAUSED; owner-এর স্পষ্ট নির্দেশ ছাড়া resume নয়।

Historical documents-এর পুরোনো status-এর পরে পাওয়া ফল current handoff-এ দেওয়া আছে। Private identifiers/references সরানো হয়েছে; T7-এর originals, raw evidence ও rollback files এই publication পরিবর্তন করে না।

## বর্তমান source ও inventory

| বিষয়                             | মান                                                           |
| -------------------------------- | ------------------------------------------------------------- |
| Canonical repository             | `developerjillur/omniroute-optimizer`                         |
| Reference application repository | `developerjillur/OmniRoute`                                   |
| Reference overlay branch         | `nexalance`                                                   |
| Reference overlay commit         | `72230a52a548b9fdc8dda0495c893f5193e5d64d`                    |
| Pristine upstream base           | `191dce8d534ceb56c28a08e71381284a9a87838f`                    |
| Upstream version                 | `3.8.53`                                                      |
| Managed overlay files            | exact count: [overlay-inventory.json](overlay-inventory.json) |

বর্তমান `nexa/`-তে reference overlay-এর সঙ্গে নতুন reliability fixes আছে; তাই সব file reference commit-এর হুবহু copy—এমন দাবি করা হচ্ছে না। প্রতিটি managed file-এর byte count, mode, Git blob SHA ও SHA-256 [overlay-inventory.json](overlay-inventory.json)-এ আছে। Manifest-এ 382টি entry: 231টি active patch, 145টি নতুন application/test file ও 6টি tooling entry। ৯টি retired patch মূল path-এ সংরক্ষিত। অতিরিক্ত deployment, overlay tests ও documentation-ও inventory-তে রয়েছে।

## কী রয়েছে

- Native Claude request, cache TTL, session/account continuity, sparse Thread continuation, effort ও streaming usage accounting-এর fixes এবং regression tests।
- Compression বন্ধ করার configuration policy ও management script। Live policy প্রয়োগ আলাদা authenticated operation।
- Model switch/restart-এর পরে native tools ও context replay সংরক্ষণ, valid silent prompt suggestion-কে অকারণে retry না করা, এবং cross-provider advisor/WebSearch সীমা স্পষ্টভাবে জানানোর fixes। Anthropic-hosted feature-এর সমান support এতে দাবি করা হচ্ছে না।
- Cache-health diagnostics, quota-aware selection, quota refresh/deduplication এবং model catalog cache-এর fixes।
- Google connection routing ও verification-state handling, native Agent Bridge TLS/DNS/lifecycle, CLI ও packaging-এর fixes।
- Bounded build, isolated package smoke, database snapshot, deployment ও rollback scripts।
- পূর্বের QA evidence, source validation notes এবং overlay পরিচালনার documentation।
- [Dependency security preparation](nexa/docs/DEPENDENCY-SECURITY-2026-11-06.md): pinned application-এর framework security corrections-এর জন্য পৃথক lock/audit evidence; source candidate প্রস্তুতি live update বা build নয়।

## Historical deployed release — ২০২৬-১০-১৪

Source ও deployed runtime `2b4158371`। Native Artifact reconnect/creation, streaming progress, bounded timeout/Thread recovery, GPT-6.1 Sol pricing এবং native usage/transport accounting-এর fixes এই snapshot-এ রয়েছে।

- Strict applicability 166/166, native 131/131, related usage/analytics/stream/transport 284/284, unchanged deployment 22/22, core typecheck ও full ESLint PASS। Full TypeScript ratchet `5806 ≤ 5830` PASS; upstream type backlog শূন্য হয়নি।
- Full dashboard-এর 620 static pages, CLI generation, package validation ও strict Bridge gates PASS। সফল package পুনর্ব্যবহার করে isolated Anthropic smoke এবং active-request drain-এর পরে runtime promotion সম্পূর্ণ। Previous runtime, consistent DB snapshot, provider/API-key IDs ও historical usage retained।
- Installed native ingress committed bytes-এর সঙ্গে exact match; native HTTPS/TLS health PASS। GPT-6.1 Sol-এর exact historical cutoff/dimension baseline-এ 19,951 rows-এর `$1583.4206430` API-equivalent estimate মিলে; এটি subscription invoice নয়।
- নতুন native app QA-তে Artifact create/publish/read, follow-up edit ও reopen; ordinary Read ও Context7 read-only documentation connector PASS। Normal interactive Claude Code Read/Edit/Read ও saved-session resume PASS; Thread continuation ও restart-এর full-history create trace retained।
- GPT-এর ছোট forced-Read tool fidelity probe PASS। পরে focused normal CLI GPT/GLM/return-Claude-এ actual Read, fixture result, exact final ও provider evidence PASS হয়েছে। GPT sequence resource interruption-এর পরে saved tool result থেকে resume করে সম্পূর্ণ হয়েছে। Automatic Artifact comment-reply/reconnect test এখনও অসম্পূর্ণ, তাই full native QA incomplete। API-key mode-এ native client-এর hosted connector availability-কে full native parity বলা হয়নি।
- ব্যবহারকারী live functionality কাজ করছে বলে জানিয়েছেন। পরে চলমান research chat-এ পাঁচটি পুরোনো Artifact-এর comment-monitor resume notice আবার দেখা গেছে; সেগুলোর ২৫–২৮ সেপ্টেম্বরের host logs-ও আছে। Installed client-এর generic recovery notice থেকে specific inner failure বা extra generation প্রমাণিত হয় না। Natural publish-এর পরে armed record পাওয়া গেলেও automatic replies বা স্থায়ী monitor recovery এখনও যাচাই হয়নি।
- Usage accounting ও unsafe ambiguous POST replay-এর source defects corrected। Historical direct-native equivalent-workload billing baseline ও কিছু retained artifacts অনুপস্থিত; 9টি account transition unresolved। Blanket zero-extra-usage guarantee দেওয়া হয়নি।

বিস্তারিত: [native Artifact ও pricing validation](nexa/docs/NATIVE-ARTIFACT-RECOVERY-AND-GPT61-PRICING-2026-10-14.md) এবং [usage audit](nexa/docs/USAGE-AUDIT-2026-10-14.md)। Private request logs, database, credentials ও runtime archives এই repository-তে নেই।

## পূর্বের release — ২০২৬-১০-১২

Source ও deployed runtime `0c0d3b1d4`। GPT থেকে Claude-এ routing বদলানোর পরে unsigned বা rejected thinking history-এর `Invalid signature in thinking block` failure সংশোধিত হয়েছে। Native dispatch ও `count_tokens` boundary-তে অকার্যকর thinking suffix সরানো হয়; valid native signature, সাধারণ text, tool IDs/results, documents ও নির্বাচিত effort সংরক্ষিত থাকে। Named upstream rejection-এ একটি সীমিত recovery retry রয়েছে। Sparse Thread history restore হওয়ার পরেও একই সুরক্ষা চলে।

- নতুন signature regression 15/15, related tests 376/376 ও MCP tests 493/493 PASS; core typecheck ও focused lint PASS। Full TypeScript ratchet `5826 ≤ 5830` PASS।
- Full Next compilation ও 620 static pages PASS। Finder-এর `.DS_Store` metadata-তে packaging থেমেছিল; শুধু task-created metadata সরিয়ে completed Next output পুনর্ব্যবহার করে packaging/gates PASS হয়েছে। Next compilation পুনরায় চালানো হয়নি। প্রথম failed pipeline receipt-ও সংরক্ষিত।
- Verified package দিয়ে production deploy, native TLS, health ও retained-data/rollback integrity PASS।
- বাস্তব GPT → Claude pending tool cycle, valid signed replay, rejected signature, `count_tokens` এবং Claude → GPT পরীক্ষা PASS। VS Code CLI `2.1.296` ও Desktop bundled engine `2.1.295`-এ Read/Bash → model switch → `/compact` → resume → reverse switch PASS।
- Native Claude app-এ Higgsfield model discovery, Higgsfield Bridge host/scene read এবং official Blender summary—চারটি read-only call PASS। দুই scene reader-ই একই saved scene-এ 442টি object পেয়েছে; saved file অপরিবর্তিত।

Source ব্যাখ্যা: [NATIVE-THINKING-SIGNATURE-SWITCH-2026-10-11.md](nexa/docs/NATIVE-THINKING-SIGNATURE-SWITCH-2026-10-11.md)। Build/deployment, actual provider/effort traces ও real QA-এর সীমাসহ ফল: [RELEASE-2026-10-12-SIGNATURE-SWITCH.md](reports/RELEASE-2026-10-12-SIGNATURE-SWITCH.md)। এটি সব provider বা সব external connector-এর পূর্ণ parity দাবি নয়; user-এর giant conversation বা iPhone UI হুবহু replay করা হয়নি।

## আগের সংরক্ষিত fixes — ২০২৬-১০-১১

- Native deferred discovery marker-কে callable tool হিসেবে পাঠানো বন্ধ; আসল connector schema ও tool history সংরক্ষণ।
- Bridge Stop/Restart-এ elevation prompt এবং verified DNS cleanup; hosts/custom inventory পড়া বা DNS cleanup ব্যর্থ হলে listener চালু থাকে। Partial IPv4/IPv6 entry-ও সরানো হয়।
- GPT → Claude → GLM mapping ও নতুন deferred MCP connector-এর পরের request-এ transport continuity regression। Optional suggestion-এর completed hidden reasoning edge case সংশোধন।
- Real native connector QA: ১৮টি callable binding-এর মধ্যে ১৭টিতে পরীক্ষিত read-only operation PASS; Vercel আংশিক। বিস্তারিত সীমা ও তিনটি routing প্রশ্নের উত্তর: [NATIVE-CONNECTORS-2026-10-11.md](nexa/docs/NATIVE-CONNECTORS-2026-10-11.md)।

- GPT Responses translation-এ model-supported নির্বাচিত reasoning effort, `max`-সহ, ঠিকভাবে pass করা। Regression: [gpt-selected-effort-passthrough.test.ts](nexa/new/tests/unit/gpt-selected-effort-passthrough.test.ts)।
- Buffered GPT response-এ প্রকৃত context-overflow error সংরক্ষণ করা, যাতে সেটি misleading empty-response failure না হয়। Regression: [native-context-overflow-error.test.ts](nexa/new/tests/unit/native-context-overflow-error.test.ts)।
- Native MCP tool schema-র unsupported lone-surrogate regex GPT-compatible projection-এ রূপান্তর; বৈধ constraint ও original native schema সংরক্ষণ। Regression: [codex-tool-unicode-pattern.test.ts](nexa/new/tests/unit/codex-tool-unicode-pattern.test.ts)।
- Agent Bridge-এর paired `undici` fetch/dispatcher, bounded buffered deadline, streaming cancellation এবং পৃথক timeout/transport errors। এতে native `/compact`-এর reproduced transport failure সংশোধিত হয়েছে। Regression: [agent-bridge-compaction-timeout.test.ts](nexa/new/tests/unit/agent-bridge-compaction-timeout.test.ts)।
- Isolated deployment smoke-এ actual selected provider/model নির্ধারণ ও শনাক্ত করা। Regression: [smoke-model.test.mjs](nexa/deploy/smoke-model.test.mjs)।

আগের source `b03f80bca`-এর full production build, 620 static pages, dashboard/CLI/package/Bridge এবং connector gates PASS। Full TypeScript ratchet-এ 5826 error ≤ 5830 baseline; এটি zero-error full typecheck নয়। Core typecheck ও focused lint PASS। Discovery/suggestion group 107, mapping group 18, DNS/Stop group 46 এবং UI group 18 PASS; group-গুলোর overlap আছে। Verified artifact দিয়ে local production deployment সম্পন্ন হয়েছে ২০২৬-১০-১১, ঢাকা সময় ২০:০১:২৬-এ; deployed runtime SHA `b03f80bca`। সম্পূর্ণ আগের runtime ও consistent database snapshot সংরক্ষিত ও যাচাইকৃত। বিস্তারিত: [RELEASE-2026-10-11.md](reports/RELEASE-2026-10-11.md)।

আগের `b03f80bca` release-এর QA-তে rejected Mixar schema, native deferred placeholder ও আসল ToolSearch-সহ trusted native TLS probe HTTP 200 পেয়েছে। Trace-এ actual target `codex/gpt-6.1-sol` এবং নির্বাচিত/upstream effort `low` → `low` যাচাইকৃত। VS Code/installed Claude Code `2.1.296` ও Claude Desktop bundled engine `2.1.295`-এ পৃথক real session-এর seed → `/compact` → resume PASS; compaction যথাক্রমে 23.223 ও 22.533 সেকেন্ড। প্রতিটিতে একটি compact boundary এবং summary/resumed response-এ আগের marker retained। Original giant conversation বা iPhone GUI হুবহু replay করা হয়নি; target model-এর প্রকৃত context limit এবং external upstream outages-এর সীমা থাকে।

এই GitHub snapshot-এ application source, regression coverage ও সংক্ষিপ্ত release report সংরক্ষিত; private request logs, account inventory, credentials বা local database অন্তর্ভুক্ত নেই। Release-এর সফল package ও স্থানীয় detailed evidence আলাদাভাবে সংরক্ষিত আছে; publication-এর জন্য সফল build পুনরায় চালানো হয়নি।

মূল layout ও tooling: [nexa/README.md](nexa/README.md)। Deployment ও rollback: [nexa/deploy/README.md](nexa/deploy/README.md)। Native Thread ও usage fixes-এর evidence: [nexa/docs/NATIVE-THREAD-USAGE-2026-10-07.md](nexa/docs/NATIVE-THREAD-USAGE-2026-10-07.md)।

## ব্যবহার

এই repository-তে overlay রয়েছে; সম্পূর্ণ OmniRoute application source ও dependencies আলাদাভাবে প্রয়োজন।

1. একটি isolated OmniRoute checkout-এ উপরের pristine upstream base নিশ্চিত করুন। Overlay engine-এর `upstream-main` local ref ওই base-এ থাকতে হবে। অন্য upstream version ব্যবহার করলে আগে patch compatibility যাচাই করুন।
2. সেই checkout-এ `nexa/` folder কপি করুন। আগে থেকে `nexa/` থাকলে তার changes ও backup যাচাই করুন; সরাসরি overwrite করবেন না।
3. **OmniRoute checkout-এর root থেকে** inventory ও patch compatibility যাচাই করুন:

   ```sh
   node nexa/status.mjs
   node nexa/apply.mjs --check
   ```

4. Build/deployment-এর আগে [versioned deployment runbook](nexa/deploy/README.md) অনুসরণ করে memory pressure, swap, disk, process budget, validation ও rollback gates যাচাই করুন। Existing verified artifact থাকলে সেটি পুনর্ব্যবহার করুন।

Application-এ পরিবর্তন শুধু overlay apply-এর সময় হয়। Applied checkout থেকে source commit করবেন না; pristine state ফিরিয়ে যাচাই করুন। Commit-এর normal hooks চালু রাখুন। এই repository upload কোনো নতুন build, deployment বা live QA-এর প্রমাণ নয়; dated documentation-এর evidence ও সীমা আলাদাভাবে পড়ুন।

## Scope ও license

এখানে tracked `nexa/` source এবং reviewed public handoff/report copies আছে। Live database, API keys, OAuth credentials, secret environment, certificate private keys, runtime prefixes, build archives এবং local task caches অন্তর্ভুক্ত নেই। Account state ও production settings source snapshot থেকে পুনরুদ্ধার করা যাবে না।

OmniRoute-derived code-এর মূল MIT license [LICENSE](LICENSE)-এ অক্ষত রাখা হয়েছে; বিস্তারিত [NOTICE.md](NOTICE.md)-এ।

Claude Code model ID ও settings preview-এর নতুন সংশোধন [model-ID record](nexa/docs/CLAUDE-CODE-MODEL-IDS-2026-11-08.md)-এ আছে। এই পরিবর্তন আগের compiled package-এ নেই; নতুন source CI, build ও live acceptance প্রয়োজন।

## নতুন model compatibility — 2026-11-18

GPT-6.2 Sol/Astra ও Gemini 4 discovery/thinking compatibility candidate Nexa overlay-তে সংরক্ষিত। Current source, validation ও live limits: [model catalog report](nexa/docs/MODEL-CATALOG-2026-11-18.md)। নতুন candidate-এর full build/live promotion এখনও হয়নি।
