import "server-only";
import type { GenerateContentResponse } from "@google/genai";
import { createClient } from "@/lib/supabase/server";
import { recordFromResponse, type UsageRecord } from "./extract";

/** Feature labels shown in the dashboard — keep in sync with FEATURE_LABEL
 * in lib/usage/summary.ts. */
export type UsageFeature = "chat" | "council" | "meeting" | "trip" | "voice" | "meeting-live";

/**
 * Inserts one row into ai_usage. user_id isn't sent: the column defaults to
 * auth.uid() (see docs/supabase-schema.sql), so the row is always attributed
 * to whoever's cookie this request carries and RLS can't be talked into
 * writing someone else's. Never throws — usage bookkeeping failing (table
 * not created yet, Supabase down, no login in local dev) must not break the
 * AI feature it's measuring.
 */
export async function insertUsage(records: UsageRecord[]): Promise<void> {
  if (records.length === 0) return;
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) return;
  try {
    const supabase = await createClient();
    const { error } = await supabase.from("ai_usage").insert(
      records.map((r) => ({
        feature: r.feature,
        model: r.model,
        text_in: r.textIn,
        audio_in: r.audioIn,
        media_in: r.mediaIn,
        cached_in: r.cachedIn,
        text_out: r.textOut,
        audio_out: r.audioOut,
        search_queries: r.searchQueries,
        cost_usd: r.costUsd,
      }))
    );
    if (error) console.error("[usage] insert failed:", error.message);
  } catch (err) {
    console.error("[usage] insert failed:", err);
  }
}

/** Record one generateContent call. Await it — a floating promise can be
 * frozen with the serverless function once the response is sent. */
export async function recordGeminiUsage(
  feature: UsageFeature,
  model: string,
  response: GenerateContentResponse
): Promise<void> {
  const record = recordFromResponse(feature, model, response);
  if (record) await insertUsage([record]);
}
