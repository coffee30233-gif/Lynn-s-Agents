import "server-only";
import { GoogleGenAI, Modality } from "@google/genai";
import { INTERPRETER_LANGUAGES, type InterpreterLanguage } from "./interpreterLanguages";

/**
 * Ephemeral tokens for the live interpreter, on Google's dedicated
 * translation model instead of the conversational Live model.
 *
 * Why not the conversational model with a "translate only" instruction:
 * that's what the interpreter first shipped with, and in real use it still
 * answered direct questions instead of translating them (asked
 * 「這家餐點好吃嗎」 on 中文⇄日本語, it replied in Chinese). A chat model
 * instructed into being a translator keeps drifting back to chatting;
 * gemini-3.5-live-translate-preview is a translation pipeline that never
 * converses.
 *
 * That model translates one way only (auto-detected input -> one fixed
 * targetLanguageCode), so a two-way pair is two sessions on the same mic,
 * one per target. echoTargetLanguage: false makes each stay silent on
 * speech already in its own target language, so exactly one of the two
 * speaks per utterance.
 *
 * The whole setup (target, instruction, transcription) is set here in the
 * token's constraints, which Google locks server-side, so the browser can't
 * repoint the token at anything else. Per Google's docs, ephemeral tokens
 * for live translation are on v1beta (the conversational token in
 * liveToken.ts uses v1alpha).
 */

export const TRANSLATE_MODEL_ID = "gemini-3.5-live-translate-preview";
export const TRANSLATE_API_VERSION = "v1beta";

export interface TranslateSessionToken {
  token: string;
  model: string;
  apiVersion: string;
  target: InterpreterLanguage;
}

export async function createTranslateSessionToken(
  target: InterpreterLanguage
): Promise<TranslateSessionToken> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not set");
  }

  const ai = new GoogleGenAI({ apiKey, httpOptions: { apiVersion: TRANSLATE_API_VERSION } });
  const lang = INTERPRETER_LANGUAGES[target];

  const token = await ai.authTokens.create({
    config: {
      uses: 1,
      newSessionExpireTime: new Date(Date.now() + 60 * 1000).toISOString(),
      liveConnectConstraints: {
        model: TRANSLATE_MODEL_ID,
        config: {
          responseModalities: [Modality.AUDIO],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          systemInstruction: lang.instruction,
          translationConfig: {
            targetLanguageCode: lang.code,
            echoTargetLanguage: false,
          },
        },
      },
    },
  });

  if (!token.name) {
    throw new Error("createTranslateSessionToken: Gemini did not return a token");
  }

  return { token: token.name, model: TRANSLATE_MODEL_ID, apiVersion: TRANSLATE_API_VERSION, target };
}
