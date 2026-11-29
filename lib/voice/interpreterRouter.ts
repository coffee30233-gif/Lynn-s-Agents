import type { InterpreterLanguage } from "./interpreterLanguages";

/**
 * Decides which of the interpreter's translate streams may be heard.
 *
 * The interpreter runs one translate-model stream per target language on
 * the same mic (see lib/voice/translateToken.ts). echoTargetLanguage: false
 * is supposed to keep a stream silent when the speech is already in its own
 * target language, but in real use it doesn't reliably: speaking Chinese on
 * 中文⇄日本語, the Japanese stream translated while the Chinese stream
 * echoed the sentence back, and both landed in one bubble as
 * 「この料理這個餐好吃嗎？はおいしいですか？」.
 *
 * So the app filters too: per utterance, it works out the spoken language
 * from the input transcript and drops the stream whose target matches it.
 * Before the language is known, the first stream to produce output owns
 * the utterance; if it then turns out to be the echo, it's evicted (the
 * caller stops its audio and removes its text) and the other stream takes
 * over.
 */

const KANA = /[぀-ヿㇰ-ㇿｦ-ﾟ]/;
const HAN = /[㐀-鿿豈-﫿]/;
const LATIN = /[A-Za-z]/;

/**
 * Spoken language from transcript text, falling back to the model's own
 * languageCode. Kana is checked first and wins over the code: Japanese
 * almost always contains kana, Chinese never does, and Google notes its
 * language detection is shaky between similar languages.
 */
export function detectLanguage(text: string, languageCode?: string): InterpreterLanguage | null {
  if (KANA.test(text)) return "ja";
  const code = (languageCode ?? "").toLowerCase();
  if (code.startsWith("ja")) return "ja";
  if (code.startsWith("zh") || code.startsWith("cmn") || code.startsWith("yue")) return "zh-TW";
  if (code.startsWith("en")) return "en";
  if (HAN.test(text)) return "zh-TW";
  if (LATIN.test(text)) return "en";
  return null;
}

/** Input fragments further apart than this start a new utterance. */
const UTTERANCE_GAP_MS = 1500;

export class InterpreterRouter {
  private lang: InterpreterLanguage | null = null;
  private owner: number | null = null;
  /** Input transcript so far, per stream: every stream transcribes the
   * same mic, and in real use one of them occasionally gets the language
   * wrong (Japanese speech transcribed as Chinese), so all are consulted. */
  private texts = new Map<number, { text: string; code?: string }>();
  private lastInputAt = -Infinity;

  constructor(private readonly targets: readonly string[]) {}

  /** Forget the current utterance, e.g. once its translation finished playing. */
  reset(): void {
    this.lang = null;
    this.owner = null;
    this.texts.clear();
    this.lastInputAt = -Infinity;
  }

  /** Kana in any stream's transcript means Japanese (Chinese transcripts
   * never contain kana); otherwise the first stream with a clear answer. */
  private detect(): InterpreterLanguage | null {
    const votes = [...this.texts.values()].map((t) => detectLanguage(t.text, t.code));
    if (votes.includes("ja")) return "ja";
    return votes.find((v) => v !== null) ?? null;
  }

  /**
   * Feed one input-transcript fragment. Returns the index of a stream that
   * had been speaking but turns out to be echoing the speaker's own
   * language: the caller should stop its audio and remove its text.
   */
  onInput(
    fragment: string,
    languageCode: string | undefined,
    now: number,
    stream = 0
  ): number | null {
    // A long gap since the previous fragment means a new utterance. Not
    // applied to the first fragment after a reset: output for THIS utterance
    // may already have claimed an owner, which must survive so it can be
    // evicted if it's the echo.
    if (this.lastInputAt !== -Infinity && now - this.lastInputAt > UTTERANCE_GAP_MS) this.reset();
    this.lastInputAt = now;
    const prev = this.texts.get(stream);
    this.texts.set(stream, { text: (prev?.text ?? "") + fragment, code: languageCode ?? prev?.code });

    const lang = this.detect();
    if (!lang) return null;
    this.lang = lang;

    if (this.owner !== null && this.targets[this.owner] === lang) {
      const evicted = this.owner;
      this.owner = null;
      return evicted;
    }
    return null;
  }

  /** Whether stream `index` is the one currently being heard. */
  isOwner(index: number): boolean {
    return this.owner === index;
  }

  /**
   * What to do with output (audio or text) from stream `index`:
   * "play" — it's the stream being heard;
   * "drop" — it echoes the spoken language, discard;
   * "hold" — another stream got there first while the language is still
   *   unknown; keep it, since it's the right one if the other gets evicted.
   */
  route(index: number): "play" | "hold" | "drop" {
    if (this.lang !== null && this.targets[index] === this.lang) return "drop";
    if (this.owner === null) this.owner = index;
    if (this.owner === index) return "play";
    return this.lang === null ? "hold" : "drop";
  }
}
