import type { SupabaseClient } from "@supabase/supabase-js";
import { SEARCH_FREE_PER_MONTH, SEARCH_USD_PER_QUERY } from "./pricing";

export type UsageRange = "month" | "30d" | "all";

export const RANGE_LABEL: Record<UsageRange, string> = {
  month: "本月",
  "30d": "近 30 天",
  all: "全部",
};

export const FEATURE_LABEL: Record<string, string> = {
  chat: "角色聊天",
  council: "議會 Council",
  meeting: "會議助理（錄音整理）",
  "meeting-live": "會議助理（即時逐字稿）",
  trip: "旅行規劃",
  voice: "即時語音教練",
};

export interface UsageRow {
  id: string;
  feature: string;
  model: string;
  textIn: number;
  audioIn: number;
  mediaIn: number;
  cachedIn: number;
  textOut: number;
  audioOut: number;
  searchQueries: number;
  costUsd: number | null;
  createdAt: string;
}

interface DbRow {
  id: string;
  feature: string;
  model: string;
  text_in: number;
  audio_in: number;
  media_in: number;
  cached_in: number;
  text_out: number;
  audio_out: number;
  search_queries: number;
  cost_usd: number | string | null;
  created_at: string;
}

const COLUMNS =
  "id, feature, model, text_in, audio_in, media_in, cached_in, text_out, audio_out, search_queries, cost_usd, created_at";
const PAGE = 1000; // Supabase's default max rows per request
const MAX_PAGES = 20;

// Taipei has no DST, so a fixed offset is exact.
const TAIPEI_OFFSET_MS = 8 * 3600_000;

/** Start of `range` as an ISO instant (null = no lower bound). Month and day
 * boundaries are Taipei midnight — that's what "本月" means to this user. */
export function rangeStart(range: UsageRange, now: Date = new Date()): string | null {
  if (range === "all") return null;
  const local = new Date(now.getTime() + TAIPEI_OFFSET_MS);
  if (range === "month") {
    return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - TAIPEI_OFFSET_MS).toISOString();
  }
  const dayStart = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - TAIPEI_OFFSET_MS;
  return new Date(dayStart - 29 * 86_400_000).toISOString();
}

/** Throws if the query fails — the page turns "table doesn't exist yet" into
 * a setup hint rather than an error page. */
export async function fetchUsageRows(supabase: SupabaseClient, since: string | null): Promise<UsageRow[]> {
  const rows: UsageRow[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    let q = supabase
      .from("ai_usage")
      .select(COLUMNS)
      .order("created_at", { ascending: false })
      .range(page * PAGE, page * PAGE + PAGE - 1);
    if (since) q = q.gte("created_at", since);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    const batch = (data ?? []) as DbRow[];
    for (const r of batch) {
      rows.push({
        id: r.id,
        feature: r.feature,
        model: r.model,
        textIn: r.text_in,
        audioIn: r.audio_in,
        mediaIn: r.media_in,
        cachedIn: r.cached_in,
        textOut: r.text_out,
        audioOut: r.audio_out,
        searchQueries: r.search_queries,
        costUsd: r.cost_usd === null ? null : Number(r.cost_usd),
        createdAt: r.created_at,
      });
    }
    if (batch.length < PAGE) break;
  }
  return rows;
}

export const inputTokens = (r: UsageRow) => r.textIn + r.audioIn + r.mediaIn + r.cachedIn;
export const outputTokens = (r: UsageRow) => r.textOut + r.audioOut;

export interface Bucket {
  key: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface UsageSummary {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  /** Token cost + Google Search overage. */
  costUsd: number;
  searchQueries: number;
  searchCostUsd: number;
  /** Calls whose model has no entry in lib/usage/pricing.ts — their tokens
   * are counted but they add $0 to the cost. */
  unpricedCalls: number;
  byFeature: Bucket[];
  byModel: Bucket[];
  /** Oldest -> newest, Taipei calendar days that had any usage. */
  byDay: Bucket[];
}

function bucketize(rows: UsageRow[], keyOf: (r: UsageRow) => string): Bucket[] {
  const map = new Map<string, Bucket>();
  for (const r of rows) {
    const key = keyOf(r);
    const b = map.get(key) ?? { key, calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
    b.calls += 1;
    b.inputTokens += inputTokens(r);
    b.outputTokens += outputTokens(r);
    b.costUsd += r.costUsd ?? 0;
    map.set(key, b);
  }
  return [...map.values()];
}

const taipeiDay = (iso: string) => new Date(new Date(iso).getTime() + TAIPEI_OFFSET_MS).toISOString().slice(0, 10);
const taipeiMonth = (iso: string) => taipeiDay(iso).slice(0, 7);

export function summarize(rows: UsageRow[]): UsageSummary {
  const inTok = rows.reduce((n, r) => n + inputTokens(r), 0);
  const outTok = rows.reduce((n, r) => n + outputTokens(r), 0);
  const tokenCost = rows.reduce((n, r) => n + (r.costUsd ?? 0), 0);

  // The free 5,000 searches/month is per calendar month, so overage is
  // worked out month by month rather than on the grand total.
  const searchesByMonth = new Map<string, number>();
  for (const r of rows) {
    if (r.searchQueries > 0) {
      const m = taipeiMonth(r.createdAt);
      searchesByMonth.set(m, (searchesByMonth.get(m) ?? 0) + r.searchQueries);
    }
  }
  let searchQueries = 0;
  let searchCostUsd = 0;
  for (const n of searchesByMonth.values()) {
    searchQueries += n;
    searchCostUsd += Math.max(0, n - SEARCH_FREE_PER_MONTH) * SEARCH_USD_PER_QUERY;
  }

  const byDay = bucketize(rows, (r) => taipeiDay(r.createdAt)).sort((a, b) => a.key.localeCompare(b.key));

  return {
    calls: rows.length,
    inputTokens: inTok,
    outputTokens: outTok,
    totalTokens: inTok + outTok,
    costUsd: tokenCost + searchCostUsd,
    searchQueries,
    searchCostUsd,
    unpricedCalls: rows.filter((r) => r.costUsd === null).length,
    byFeature: bucketize(rows, (r) => r.feature).sort((a, b) => b.costUsd - a.costUsd || b.calls - a.calls),
    byModel: bucketize(rows, (r) => r.model).sort((a, b) => b.costUsd - a.costUsd || b.calls - a.calls),
    byDay,
  };
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1000).toFixed(1)}K`;
  return n.toLocaleString("en-US");
}

export function formatUsd(n: number): string {
  if (n === 0) return "$0";
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(n < 100 ? 3 : 2)}`;
}

export function formatTwd(usd: number, rate: number): string {
  const twd = usd * rate;
  if (twd === 0) return "NT$0";
  if (twd < 1) return `NT$${twd.toFixed(2)}`;
  return `NT$${Math.round(twd).toLocaleString("en-US")}`;
}
