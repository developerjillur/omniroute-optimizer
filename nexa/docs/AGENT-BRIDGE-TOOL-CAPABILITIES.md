# Claude Code-এর tool অন্য provider-এ পাঠানো

Claude Code কোনো turn-এ একটি মাত্র tool call অনুমোদন করলে সেটি `tool_choice.disable_parallel_tool_use: true` পাঠায়। Codex-এর Responses পথে এটি `parallel_tool_calls: false` হয়। Gemini ও Antigravity-তে callable client tool থাকলে এই শর্তের জন্য bridge provider-কে অনুরোধ পাঠানোর আগে `400 unsupported_feature` দেয়। `tool_choice: none` এবং tool-বিহীন turn চলতে পারে।

| Claude-এর অনুরোধ | Bridge-এর আচরণ |
| --- | --- |
| নিজের schema-সহ `Read`, `Write`, MCP বা client-side search | অনুবাদে client tool হিসেবে যায়। |
| Anthropic-hosted `web_fetch`, `code_execution` বা dated tool-search | কাজটি করতে পারে এমন native Claude route প্রয়োজন। নির্বাচিত অন্য tool বা `none` এই declaration-কে বাদ দিতে পারে। |
| Dated `bash`, `computer`, `text_editor` বা `memory`, যার input schema কেবল Anthropic জানে | অন্য provider-এ এই সক্রিয় declaration পাঠালে স্পষ্ট error ফেরে। নিজের input schema-সহ client function পাঠানো যায়। |
| Gemini-তে একমাত্র hosted `web_search`, automatic নির্বাচন, কোনো অতিরিক্ত শর্ত নেই | Google grounding ব্যবহার করা যায়। কোনো নির্দিষ্ট উত্তরে অনুসন্ধান হবে কি না Google নির্ধারণ করে। |
| Gemini-তে আবশ্যিক hosted search, অথবা সক্রিয় hosted search-এ `max_uses`, domain বা location শর্ত | `400 unsupported_feature` ফেরে। একমাত্র search-এ Claude Code-এর `max_uses: 8` থাকলেও একই নিয়ম। |
| Codex Responses-এ সক্রিয় hosted search | সমর্থিত domain filter পাঠানো হয়। সক্রিয় `max_uses` পাঠালে স্পষ্ট error ফেরে। |
| সাধারণ Chat Completions-এ একমাত্র বা নির্দিষ্ট করে চাওয়া hosted search | এই অনুবাদ পথে search-এর server result ফেরানোর ব্যবস্থা নেই। Bridge স্পষ্ট error দেয়। |

Gemini-তে একই তালিকায় ঐচ্ছিক hosted search ও client tool থাকলে client tool ব্যবহার করা যায়। Codex Responses-এ এমন তালিকায় অসমর্থিত `max_uses` থাকলে শুধু সেই search declaration বাদ পড়ে। সরাসরি native Claude route তার নিজস্ব tool ও শর্ত গ্রহণ করে।

স্থানীয় regression-এর অনুরোধ ও প্রত্যাশিত ফল [nexa-translated-tool-capabilities.test.ts](../new/tests/unit/nexa-translated-tool-capabilities.test.ts)-এ আছে।
