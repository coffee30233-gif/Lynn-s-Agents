import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { normalizeModelId } from "@/lib/usage/pricing";
import { recordFromUsage } from "@/lib/usage/extract";
import { insertUsage } from "@/lib/usage/record";

const FEATURES = ["voice", "meeting-live"] as const;
// Sanity ceiling per counter — a multi-hour live session is still far below this.
const MAX_TOKENS = 50_000_000;

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v), MAX_TOKENS) : undefined;
}

function details(v: unknown) {
  if (!Array.isArray(v)) return undefined;
  return v
    .filter((d): d is { modality: string; tokenCount: number } => typeof d?.modality === "string")
    .slice(0, 8)
    .map((d) => ({ modality: d.modality, tokenCount: num(d.tokenCount) ?? 0 }));
}

/**
 * POST /api/usage/live — the browser reports a finished Live API session's
 * token usage (the server never sees it; the WebSocket goes straight to
 * Gemini). The cost is recomputed here from the token counts so the client
 * can't send an arbitrary price, and model/feature are allow-listed. Rows
 * are always attributed to the logged-in user (see insertUsage).
 */
export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let body: { feature?: unknown; model?: unknown; usage?: Record<string, unknown> };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const feature = FEATURES.find((f) => f === body.feature);
  const model = typeof body.model === "string" ? normalizeModelId(body.model) : "";
  // Any plausible model id is accepted, not just priced ones: the live hooks
  // follow whatever model the token route hands out, and a model that's
  // missing from lib/usage/pricing.ts should still show up (flagged
  // "unpriced") instead of silently dropping its usage.
  if (!feature || !/^[\w.\-]{1,80}$/.test(model) || !body.usage || typeof body.usage !== "object") {
    return NextResponse.json({ error: "Invalid usage report" }, { status: 400 });
  }

  const u = body.usage;
  const record = recordFromUsage(feature, model, {
    promptTokenCount: num(u.promptTokenCount),
    responseTokenCount: num(u.responseTokenCount),
    thoughtsTokenCount: num(u.thoughtsTokenCount),
    toolUsePromptTokenCount: num(u.toolUsePromptTokenCount),
    cachedContentTokenCount: num(u.cachedContentTokenCount),
    promptTokensDetails: details(u.promptTokensDetails) as never,
    responseTokensDetails: details(u.responseTokensDetails) as never,
  });
  if (!record) return NextResponse.json({ ok: true, recorded: false });

  await insertUsage([record]);
  return NextResponse.json({ ok: true, recorded: true });
}
