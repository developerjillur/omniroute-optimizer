# নতুন model catalog ও compatibility — 2026-11-18

## Antigravity-তে Hydrogen ও Argon যাচাই — ২০২৬-১১-১৯

তিনটি সক্রিয় IDE সংযোগের মডেল তালিকা আলাদাভাবে রিফ্রেশ করলে প্রতিটিতে
HTTP 200 এবং `source: api` সহ ১১টি মডেল পাওয়া যায়। নতুন পরিবারগুলোর মধ্যে
শুধু `gemini-4-hydrogen-sonar` এসেছে। তিনটি CLI সংযোগের সংরক্ষিত তালিকাতেও
একই ID ছিল। স্থানীয় official CLI 1.5.9-এর `agy models` ছয়টি মডেল দেখিয়েছে।
এই ফলগুলো নির্দিষ্ট সময় ও সংযোগের জন্য প্রযোজ্য।

একটি নির্দিষ্ট IDE সংযোগে `https://omni.local/v1/chat/completions` দিয়ে
`antigravity/gemini-4-hydrogen-sonar` এবং `antigravity/gemini-4-argon`
পরীক্ষা করা হয়। উভয় অনুরোধে স্থানীয় catalog যাচাই HTTP 400 দিয়েছে।
ছয়টি সংযোগেই সংরক্ষিত `excludedModels`-এ `gemini-4*` ও `*argon*` ছিল।
প্রথম নিয়মটি আবিষ্কৃত Hydrogen Sonar-কেও routing থেকে বাদ দেয়।
Argon-এর ক্ষেত্রে রিফ্রেশ করা IDE তালিকায় bare ID বা tier ID-ও পাওয়া যায়নি।
এই দুই পরীক্ষায় upstream generation হয়নি।

Argon-এর bare alias-এর target `gemini-4-argon-medium`। পরবর্তী পরীক্ষায়
একই সংযোগে discovery, সংযোগের নিজস্ব নিয়ম এবং নির্দিষ্ট মডেলের বাস্তব
উত্তর আলাদাভাবে যাচাই করতে হবে। Google-এর official CLI তালিকায় Argon-এর
tier ID-গুলোর উদাহরণ আছে। [Google Antigravity CLI](https://antigravity.google/docs/cli/headless/)

## Live acceptance — 2026-11-19

**v3.8.54 build `40306d68be01ef55b40c7fbbdd4d455a910827bb` এখন live।**
[সম্পূর্ণ release receipt](V3.8.54-RELEASE-RECEIPT-2026-11-19.json)।
Full source validation, 2896 source test execution, 674/674 static page ও full production build পাস।
Mac Node 24.15.0 arm64-এ SQLite/Sharp/wreq, actual installed security audit,
দুটি automatic Bridge cold start, certificate verification, untrusted-CA rejection এবং
native `count_tokens` forwarding পাস। Generation call 0।

147টি original table-এর 8,419,904টি original typed row যাচাই হয়েছে; পুরোনো migration
ledger পৃথক accepted migration receipt-এ আছে। দুই নির্দিষ্ট authenticated caller-এর
monotonic `last_used_at` ছাড়া credential/scope/config/history value retained।
Same-schema runtime-only cutover-এ current database replace হয়নি; original
path/inode/owner/mode ও 22টি protected file অক্ষত। Active inference 0 থাকাকালে প্রায়
5 সেকেন্ডে cutover হয়েছে। HTTPS IPv4/IPv6, backend 8443 ও native ingress 443 TLS পাস;
Bridge নিজে উঠেছে। User app/session বা root job পরিবর্তন করা হয়নি। CLI/VS Code-এর
existing Off/direct intent retained।

Python 3.14 strict X509 verifier পুরোনো certificate profile-এ missing Authority Key
Identifier পেয়েছে। দুটি failed receipt retained; সেগুলো PASS গণনা হয়নি। Existing CA
অক্ষত রেখে production Node 24 verification এবং untrusted-CA negative control পাস।
এটি সব TLS stack-এর compatibility claim নয়। দুই Google account catalog Hydrogen
Sonar দিয়েছে; Argon/Carbon সেগুলোতে advertise হয়নি। Metadata support ও entitlement
পৃথক। Physical Mac reboot, provider generation/entitlement, creative-quality parity
বা permanent availability দাবি করা হয়নি।


## বর্তমান অবস্থা

Source ও tests validation সম্পন্ন। Final source commit
`7737c7e5b8946c5247fd0cbb561f24da0b7cc812`-এ metadata tests 10/10 এবং
application/adapter tests 297/297 পাস; fail/skip 0। সব 231টি active patch,
manifest, core typecheck, lint এবং docs-all পাস। পূর্ণ compiler তুলনায় pristine
7361, applied 7313 diagnostic; নতুন diagnostic identity 0। এটি zero-type-error দাবি নয়।

[Accepted CI run](https://github.com/developerjillur/omniroute-optimizer/actions/runs/44237248865)
এবং [machine-readable receipt](MODEL-CATALOG-VALIDATION-2026-11-18.json)।

Operator-এর সর্বশেষ সিদ্ধান্ত অনুযায়ী build ও live promotion পরে হবে। এই candidate
দিয়ে local full build/pack/install হয়নি। বর্তমান live version v3.8.53 অক্ষত;
শেষ checks-এ core ও certificate-verified HTTPS IPv4/IPv6 health তিনটিই 200।
Claude settings, core `.env`, startup plist ও hosts-এর protected hashes আগের মতোই আছে।

## বর্তমান evidence

- দুই active Codex connection-এর authenticated discovery-তে `gpt-6.2-sol` ও
  `gpt-6.2-astra` আগেই এসেছে। Provider dashboard-এ imported rows দেখা গেছে।
  সাধারণ `/api/models` শুধু static catalog enumerate করছিল; ফলে discovery-তে
  পাওয়া নতুন model সাধারণ picker-এ থাকত না।
- Codex discovery দুই model-এর জন্য 872000 input limit, Responses format,
  vision এবং `low`, `medium`, `high`, `xhigh`, `max`, `ultra` effort দিয়েছে।
  Public API-এর 1050000 context-এর সঙ্গে এই provider-specific input limit মেশানো হয়নি।
- Google refresh-এর পরেও cached catalog-এ `gemini-4-hydrogen-disabled`,
  `gemini-4-argon-disabled`, `gemini-4-carbon-disabled` placeholder ছিল।
  Placeholder-কে callable model হিসেবে দেখানো যাবে না; suffix সরিয়ে account access বানানো হয়নি।
- Operator জানিয়েছেন official app-এ Hydrogen ও Argon select করা যায়, Carbon যায় না।
  OmniRoute-এর account-specific catalog ঠিক হওয়ার বিষয়টি build-এর পর যাচাই বাকি।
- Installed official Antigravity app-এর version 2.28.2; পুরোনো IDE fallback 2.5.5।
  Version resolver এখন installed metadata-কে minimum হিসেবে নেয় এবং বর্তমান release feed-ও পড়ে।
  Official CLI 1.5.8 release অনুযায়ী CLI compatibility fallback হালনাগাদ হয়েছে।

## Nexa source পরিবর্তন

1. Dashboard catalog এখন active synced chat/Responses rows-ও enumerate করে।
   Operator alias, hidden model, paid-model filter ও connection exclusions বজায় থাকে।
2. Google discovery এবং cached-row normalization থেকে disabled placeholder বাদ পড়ে।
   পুরোনো raw database evidence মুছে ফেলা হয় না।
3. Native `:fetchAvailableModels` discovery-তে assigned project পাঠানো হয়।
   অন্য discovery endpoint-এর body অপরিবর্তিত থাকে। Project/version mismatch এই
   account-এর কারণ কি না এখনও upstream comparison দিয়ে প্রমাণিত হয়নি।
4. Hydrogen ও Carbon-এর canonical ID যথাক্রমে official high ও medium tier-এ resolve হয়।
   Account discovery-এর অনুমতি প্রয়োজন; নতুন mapping access দেয় না।
5. Gemini 4-এ numeric `thinkingBudget`, বিশেষ করে `0`, তৈরি করা হয় না।
   কোনো explicit level না থাকলে native default থাকে; Hydrogen-এর explicit XHIGH/max রাখা হয়।
   Gemini 3.8-এর আগের zero-budget আচরণ অক্ষত।
6. GPT-6.2 Sol/Astra-এর Responses/tool/vision fallback metadata ও API/Codex cost
   estimates যোগ হয়েছে। Codex-এর separate cache-write charge নেই; credit/PAYG speed
   multiplier included-plan quota হিসেবে ব্যাখ্যা করা হয় না। পুরোনো pricing override অক্ষত।
7. নতুন Gemini API registry metadata-তে Hydrogen-এর 65536 ও Carbon-এর 32768
   conservative foreground output cap রাখা হয়েছে। এটি 1M-token foreground output বা
   background long-decode implementation-এর দাবি নয়।
8. Hydrogen/Carbon-এর নিজস্ব central specification generic `gemini-4` alias-এর
   আগে resolve হয়; GPT-6.2-এর public API specifications-ও আলাদা আছে। Codex-এর
   ছোট provider-specific window বজায় থাকে। Gemini ও Antigravity-এর actual request
   translators দিয়েও Hydrogen XHIGH এবং numeric budget বাদ দেওয়ার test আছে।

## Validation ও সীমা

- Local pure helpers: 10 tests, 10 pass, 0 fail, 0 skip; observed family peak 105.44 MiB।
- প্রথম formatter 128 MiB family budget অতিক্রম করায় নিজের process stop হয়েছিল।
  File ধরে sequential `--jitless` formatting-এর peak 69.05 MiB; system pressure normal ছিল।
- প্রথম helper invocation-এ `--jitless`-এর কারণে native TypeScript-এর WebAssembly
  loader চলেনি; সেটি environment failure, regression reproduction নয়। পরের run-এ
  শুধু ওই flag সরিয়ে 10/10 tests পাস হয়েছে। পুরোনো receipts সংরক্ষিত।
- নতুন scoped GitHub workflow pinned v3.8.53-তে সব overlay patch applicability,
  isolated adapter/dashboard tests, পুরোনো pricing/effort/Fable regressions,
  completed compiler diagnostics comparison এবং docs-all পরীক্ষা করেছে।
- প্রথম application run-এ 295টির মধ্যে 293টি পাস, 2টি ব্যর্থ। দুই failure-তেই
  পুরোনো test `1.3.4` CLI header আশা করেছিল; নতুন fallback `1.5.8` অনুযায়ী শুধু
  ওই exact expectations আপডেট হয়েছে। অন্য header checks বা functional assertion বাদ যায়নি।
  প্রথম run: https://github.com/developerjillur/omniroute-optimizer/actions/runs/44232777124 ।
- দ্বিতীয় run-এ metadata 10/10 ও application 295/295 tests, core typecheck,
  lint এবং docs-all পাস। পূর্ণ compiler তুলনায় pristine 7361, applied 7314
  diagnostic পাওয়া গেলেও নতুন `TS2538` identity 1টি থাকায় acceptance ব্যর্থ হয়।
  Dashboard-এর provider index string করে ওই error সংশোধিত; ceiling বাড়ানো হয়নি।
  দ্বিতীয় run: https://github.com/developerjillur/omniroute-optimizer/actions/runs/44233522999 ।
- তৃতীয় run-এ actual translator cases-সহ 297/297 runtime tests পাস। আগের
  application `TS2538` আর ছিল না; নতুন test call-এ required stream argument না
  দেওয়ায় `TS2554` 1টি পাওয়া যায়। Non-streaming flag explicit করে সংশোধন হয়েছে।
  তৃতীয় run: https://github.com/developerjillur/omniroute-optimizer/actions/runs/44235284412 ।
- Final run-এ 10/10 ও 297/297 tests, পূর্ণ compiler comparison, lint এবং docs-all
  সব পাস। দুই compiler-ই সম্পূর্ণ হয়েছে; inherited diagnostics-এর জন্য exit status
  2, signal null। অনুমোদিত 7314 ceiling বা পুরোনো release records বাড়ানো হয়নি।
- Model generation বা inference-token ব্যবহার, account enable/rotation, default model
  switch, root job change, app update বা live restart করা হয়নি।
- Google Hydrogen/Carbon-এর নতুন local pricing override এই ধাপে লেখা হয়নি;
  Gemini API, Cloud pricing ও Antigravity subscription quota এক হিসেবে ধরা হয়নি।
- Provider dashboard-এর Playground-এ `catalog_build_timeout`-ও দেখা গেছে; এটি নতুন
  model-এর successful generation-এর evidence নয়। বর্তমান model task দিয়ে সেই
  আলাদা catalog latency issue সমাধান হয়েছে বলা যাবে না।
- Google provider-এর `Sync` control refresh নয়, auto-sync toggle। একটি control ভুল করে
  toggle হয়েছিল এবং সঙ্গে সঙ্গে আগের enabled অবস্থায় ফিরিয়ে দেওয়া হয়েছে; active
  Google connections-এর auto-sync শেষে enabled ছিল। Manual import আলাদা control দিয়ে হয়েছে।

## Official sources

যাচাইয়ের তারিখ: 2026-11-18।

- [GPT-6.2 Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol)
- [GPT-6.2 Astra](https://developers.openai.com/api/docs/models/gpt-6.2-astra)
- [Codex pricing ও speed multipliers](https://learn.chatgpt.com/docs/pricing)
- [Gemini 4 Hydrogen](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/4-hydrogen)
- [Gemini 4 Carbon](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/4-carbon)
- [Gemini 4 Argon](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/4-argon)
- [Antigravity model slugs](https://antigravity.google/docs/cli/headless/)
- [Antigravity changelog](https://antigravity.google/docs/changelog)

Private resource/API receipts ও read-only metadata snapshot:
`/Volumes/NexaWork/Work/omniroute-models-2026-11-18`।
