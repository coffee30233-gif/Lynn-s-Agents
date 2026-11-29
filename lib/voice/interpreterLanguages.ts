/**
 * Language pairs the live interpreter can work between. Shared by the voice
 * page (picker) and /api/live/token (mints one translate stream per target),
 * so this file must stay free of server-only imports.
 */

export type InterpreterLanguage = "zh-TW" | "en" | "ja";

export const INTERPRETER_LANGUAGES: Record<
  InterpreterLanguage,
  {
    label: string;
    /** BCP-47 code the translate model accepts as targetLanguageCode. */
    code: string;
    /** Translation-only guidance for streams that translate INTO this language. */
    instruction: string;
  }
> = {
  "zh-TW": {
    label: "中文",
    code: "zh-Hant", // zh-TW isn't in the model's language table; zh-Hant is
    instruction:
      "Translate into Traditional Chinese as spoken in Taiwan: Traditional characters and Taiwan wording (台灣用語, e.g. 軟體 not 软件, 影片 not 视频, 資訊 not 信息), never Simplified or Mainland-only wording.",
  },
  en: {
    label: "English",
    code: "en",
    instruction: "Translate into natural, everyday spoken English.",
  },
  ja: {
    label: "日本語",
    code: "ja",
    instruction:
      "Translate into natural spoken Japanese, polite form (です／ます) unless the speaker is clearly casual.",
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

/**
 * The translate model only works in one direction (auto-detected input ->
 * one fixed target), so a two-way pair runs one stream per target language.
 * Returned in pair order: [into B, into A].
 */
export function interpreterTargets(pairIdValue: unknown): InterpreterLanguage[] {
  const [a, b] = parsePairId(pairIdValue);
  return [b, a];
}
