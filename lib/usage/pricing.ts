/**
 * Gemini API list prices (Standard paid tier), USD per 1M tokens — read from
 * Google's pricing page on 2026-12-02. These are ESTIMATES of what the
 * usage would cost on the paid tier: if the API key is on the free tier the
 * real bill is $0, and any discount/credit on the account isn't reflected.
 *
 * To add a model or update a price, edit PRICES below — nothing else needs
 * to change. A price list is an array of { from, ... } entries: the entry
 * with the latest `from` that's <= the call's timestamp wins, which is how
 * gemini-3.6-flash's promo pricing (ends 2026-12-31) steps up on 2027-01-01
 * without anyone remembering to edit this file. Cost is computed once at
 * record time and stored, so past rows keep the price that applied then.
 */

export interface ModelPrice {
  /** ISO date this price starts applying (inclusive). */
  from: string;
  /** USD per 1M tokens. */
  textIn: number;
  /** Falls back to textIn when a model has no separate audio rate. */
  audioIn?: number;
  /** Image/video input; falls back to textIn. */
  mediaIn?: number;
  /** Output rate for text — thinking tokens are billed at this too. */
  textOut: number;
  audioOut?: number;
  /** Implicit/explicit cache hits, text/image/video input. Falls back to textIn. */
  cachedIn?: number;
  cachedAudioIn?: number;
}

const PRICES: Record<string, ModelPrice[]> = {
  "gemini-3.1-flash-lite": [
    { from: "2000-01-01", textIn: 0.25, audioIn: 0.5, textOut: 1.5, cachedIn: 0.025, cachedAudioIn: 0.05 },
  ],
  "gemini-3.6-flash": [
    { from: "2000-01-01", textIn: 0.75, textOut: 3.75, cachedIn: 0.075 },
    // Promo pricing ends 2026-12-31.
    { from: "2027-01-01", textIn: 1.5, textOut: 7.5, cachedIn: 0.15 },
  ],
  // Realtime voice coach (conversational audio in/out).
  "gemini-3.1-flash-live-preview": [
    { from: "2000-01-01", textIn: 0.75, audioIn: 3.0, mediaIn: 1.0, textOut: 4.5, audioOut: 12.0 },
  ],
  // Live interpreter (speech-to-speech translation): audio in, audio out.
  "gemini-3.5-live-translate-preview": [
    { from: "2000-01-01", textIn: 3.5, audioIn: 3.5, textOut: 21.0, audioOut: 21.0 },
  ],
  // Live meeting transcription: audio in, text out.
  "gemini-3.5-transcribe-live": [{ from: "2000-01-01", textIn: 3.5, audioIn: 3.5, textOut: 21.0 }],
};

/** Google Search grounding: first 5,000 requests/month are free (shared
 * across Gemini 3+ models), then $14 per 1,000. */
export const SEARCH_FREE_PER_MONTH = 5000;
export const SEARCH_USD_PER_QUERY = 14 / 1000;

/** Rough USD->TWD rate used for display only. Override with USD_TWD_RATE. */
export function getUsdTwdRate(): number {
  const fromEnv = Number(process.env.USD_TWD_RATE);
  return Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : 32;
}

/** "models/gemini-3.1-flash-live-preview" -> "gemini-3.1-flash-live-preview" */
export function normalizeModelId(model: string): string {
  return model.replace(/^models\//, "");
}

export function getPrice(model: string, at: Date = new Date()): ModelPrice | null {
  const list = PRICES[normalizeModelId(model)];
  if (!list) return null;
  const iso = at.toISOString().slice(0, 10);
  let chosen: ModelPrice | null = null;
  for (const p of list) if (p.from <= iso && (!chosen || p.from > chosen.from)) chosen = p;
  return chosen;
}

export function isKnownModel(model: string): boolean {
  return normalizeModelId(model) in PRICES;
}

/** Token counts split the way the price list needs them. */
export interface TokenBreakdown {
  textIn: number;
  audioIn: number;
  mediaIn: number;
  cachedIn: number;
  textOut: number; // includes thinking tokens
  audioOut: number;
}

/** Returns USD, or null when the model has no price entry (shown as
 * "unpriced" in the dashboard instead of silently counting as $0). */
export function computeCostUsd(model: string, t: TokenBreakdown, at: Date = new Date()): number | null {
  const p = getPrice(model, at);
  if (!p) return null;
  const perM = 1_000_000;
  const cost =
    (t.textIn * p.textIn +
      t.audioIn * (p.audioIn ?? p.textIn) +
      t.mediaIn * (p.mediaIn ?? p.textIn) +
      t.cachedIn * (p.cachedIn ?? p.textIn) +
      t.textOut * p.textOut +
      t.audioOut * (p.audioOut ?? p.textOut)) /
    perM;
  return cost;
}
