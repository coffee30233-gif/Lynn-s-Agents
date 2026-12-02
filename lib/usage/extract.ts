import type { GenerateContentResponse, ModalityTokenCount, UsageMetadata } from "@google/genai";
import { computeCostUsd, type TokenBreakdown } from "./pricing";

/** One AI call's usage, ready to insert into the ai_usage table. Pure data —
 * safe to import from client code too (the Live-API hooks build these in the
 * browser and POST them to /api/usage/live). */
export interface UsageRecord {
  feature: string;
  model: string;
  textIn: number;
  audioIn: number;
  mediaIn: number;
  cachedIn: number;
  /** Includes thinking tokens, since they're billed as output. */
  textOut: number;
  audioOut: number;
  searchQueries: number;
  costUsd: number | null;
}

type Usage = Partial<UsageMetadata> & {
  candidatesTokenCount?: number;
  candidatesTokensDetails?: ModalityTokenCount[];
};

function sumModality(details: ModalityTokenCount[] | undefined, ...modalities: string[]): number {
  return (details ?? [])
    .filter((d) => d.modality && modalities.includes(d.modality))
    .reduce((n, d) => n + (d.tokenCount ?? 0), 0);
}

/** Maps Gemini's usageMetadata (generateContent or Live API shape) onto the
 * price list's buckets. Without per-modality details the whole prompt counts
 * as text and the whole response as text output. */
export function breakdownFromUsage(u: Usage): TokenBreakdown {
  const promptTotal = u.promptTokenCount ?? 0;
  const cachedTotal = u.cachedContentTokenCount ?? 0;

  const audioPrompt = sumModality(u.promptTokensDetails, "AUDIO");
  const mediaPrompt = sumModality(u.promptTokensDetails, "IMAGE", "VIDEO", "DOCUMENT");
  const textPrompt = u.promptTokensDetails
    ? sumModality(u.promptTokensDetails, "TEXT", "MODALITY_UNSPECIFIED")
    : promptTotal;

  // Tool results (Google Search snippets) are fed back as extra input.
  const toolUse = u.toolUsePromptTokenCount ?? 0;

  // Cached tokens are a subset of the prompt count, billed at the cheaper
  // cached rate instead of the normal one — taken out of text input (this
  // app has no cached audio/media).
  const cached = Math.min(cachedTotal, textPrompt);

  const responseTotal = (u.candidatesTokenCount ?? u.responseTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0);
  const responseDetails = u.candidatesTokensDetails ?? u.responseTokensDetails;
  const audioOut = Math.min(sumModality(responseDetails, "AUDIO"), responseTotal);

  return {
    textIn: Math.max(0, textPrompt - cached) + toolUse,
    audioIn: audioPrompt,
    mediaIn: mediaPrompt,
    cachedIn: cached,
    textOut: Math.max(0, responseTotal - audioOut),
    audioOut,
  };
}

export function recordFromUsage(
  feature: string,
  model: string,
  usage: Usage | undefined,
  searchQueries = 0
): UsageRecord | null {
  if (!usage) return null;
  const t = breakdownFromUsage(usage);
  if (Object.values(t).every((n) => n === 0)) return null;
  return { feature, model, ...t, searchQueries, costUsd: computeCostUsd(model, t) };
}

/** From a generateContent response: usage plus how many Google Search
 * queries the model ran (each is billable beyond the monthly free quota). */
export function recordFromResponse(
  feature: string,
  model: string,
  response: GenerateContentResponse
): UsageRecord | null {
  const searches = response.candidates?.[0]?.groundingMetadata?.webSearchQueries?.length ?? 0;
  return recordFromUsage(feature, model, response.usageMetadata, searches);
}
