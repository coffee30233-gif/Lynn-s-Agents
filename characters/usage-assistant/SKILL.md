# 用量助理

This character has no chat interface — its homepage card (`href` in
`profile.json`) links straight to `/usage` instead of `/chat/usage-assistant`.
It exists purely so the usage dashboard shows up in the homepage character
grid alongside the other tools (same arrangement as the meeting assistant and
trip planner).

This file is never read: `loadSkill()`/`buildSystemPrompt()` are only called
from the `/api/chat` and Live-token-minting paths, and this character never
reaches either. The actual logic lives in `lib/usage/` (pricing, recording,
summarizing) and `app/usage/page.tsx`.
