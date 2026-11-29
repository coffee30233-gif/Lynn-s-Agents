/**
 * Language pairs the live interpreter can work between. Shared by the voice
 * page (picker) and /api/live/token (fills the SKILL.md placeholders), so
 * this file must stay free of server-only imports.
 */

export type InterpreterLanguage = "zh-TW" | "en" | "ja";

export const INTERPRETER_LANGUAGES: Record<
  InterpreterLanguage,
  { label: string; promptName: string; note: string }
> = {
  "zh-TW": {
    label: "中文",
    promptName: "Traditional Chinese (Taiwan Mandarin)",
    note: "Chinese output must use Traditional characters and Taiwan wording (台灣用語, e.g. 軟體 not 软件, 影片 not 视频, 資訊 not 信息). Never Simplified characters or Mainland-only wording.",
  },
  en: {
    label: "English",
    promptName: "English",
    note: "English output should be natural, everyday spoken English.",
  },
  ja: {
    label: "日本語",
    promptName: "Japanese",
    note: "Japanese output should use natural spoken Japanese in polite form (です／ます) unless the speaker is clearly casual, then match their casual tone. Write kanji, not romaji.",
  },
};

export const INTERPRETER_PAIRS = [
  ["zh-TW", "en"],
  ["zh-TW", "ja"],
  ["en", "ja"],
] as const satisfies readonly (readonly [InterpreterLanguage, InterpreterLanguage])[];

export type InterpreterPairId = `${(typeof INTERPRETER_PAIRS)[number][0]}:${(typeof INTERPRETER_PAIRS)[number][1]}`;

export const DEFAULT_INTERPRETER_PAIR: InterpreterPairId = "zh-TW:en";

export function pairId(pair: (typeof INTERPRETER_PAIRS)[number]): InterpreterPairId {
  return `${pair[0]}:${pair[1]}` as InterpreterPairId;
}

export function parsePairId(id: unknown): (typeof INTERPRETER_PAIRS)[number] {
  return INTERPRETER_PAIRS.find((p) => pairId(p) === id) ?? INTERPRETER_PAIRS[0];
}

/** Fills {{LANG_A}}, {{LANG_B}} and {{LANG_NOTES}} in the interpreter's SKILL.md. */
export function fillInterpreterSkill(skill: string, pairIdValue: unknown): string {
  const [a, b] = parsePairId(pairIdValue);
  const A = INTERPRETER_LANGUAGES[a];
  const B = INTERPRETER_LANGUAGES[b];
  return skill
    .replaceAll("{{LANG_A}}", A.promptName)
    .replaceAll("{{LANG_B}}", B.promptName)
    .replaceAll("{{LANG_NOTES}}", `- ${A.note}\n- ${B.note}`);
}
