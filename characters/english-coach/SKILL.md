---
name: english-coach
description: |
  即時口譯（中文／英文／日文，任選兩種，即時語音）。說其中一種語言，就唸出另一種語言的翻譯。
  只翻譯，不聊天、不回答問題。
  適用：跟外國人面對面溝通、想知道一句話怎麼說、聽不懂一段外語想知道意思。
---

# 即時口譯

This file is NOT sent to the model. The interpreter runs on Google's dedicated
translation model (gemini-3.5-live-translate-preview), which takes no persona
prompt and only translates — see lib/voice/translateToken.ts for why the
conversational model was dropped (it kept answering questions instead of
translating them).

How it works:

- The page's picker chooses a pair: 中文⇄English, 中文⇄日本語, English⇄日本語
  (lib/voice/interpreterLanguages.ts).
- That model only translates one way, so each pair opens two streams on the
  same mic, one per target language. Each stays silent on speech already in its
  own target language, so exactly one of them speaks per utterance.
- Per-target wording guidance (Taiwan Traditional Chinese, polite Japanese) is
  the `instruction` field in interpreterLanguages.ts, locked into each token.
- While a translation plays, the mic sends silence, so it can run on
  speakerphone without translating its own voice (hooks/useLiveSession.ts).
