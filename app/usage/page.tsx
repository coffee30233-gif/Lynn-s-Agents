import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { getUsdTwdRate } from "@/lib/usage/pricing";
import {
  FEATURE_LABEL,
  RANGE_LABEL,
  fetchUsageRows,
  formatTokens,
  formatTwd,
  formatUsd,
  inputTokens,
  outputTokens,
  rangeStart,
  summarize,
  type Bucket,
  type UsageRange,
} from "@/lib/usage/summary";

// Reads the logged-in user's rows on every visit — never cache.
export const dynamic = "force-dynamic";

const RANGES: UsageRange[] = ["month", "30d", "all"];

function parseRange(v: string | string[] | undefined): UsageRange {
  const s = Array.isArray(v) ? v[0] : v;
  return RANGES.find((r) => r === s) ?? "month";
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="safe-top min-h-dvh bg-ink-950">
      <div className="mx-auto max-w-2xl px-6 py-8 sm:py-16">
        <div className="mb-8 flex items-center justify-between">
          <h1 className="text-2xl font-bold text-white">用量助理 · Usage</h1>
          <Link href="/" className="text-sm text-white/40 transition-colors hover:text-white/80">
            ← Lynn&rsquo;s Agents
          </Link>
        </div>
        {children}
      </div>
    </main>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return <p className="rounded-2xl border border-white/10 bg-white/[0.03] p-5 text-sm leading-relaxed text-white/50">{children}</p>;
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
      <p className="text-xs text-white/40">{label}</p>
      <p className="mt-1.5 text-xl font-semibold text-white">{value}</p>
      {sub && <p className="mt-1 text-xs text-white/30">{sub}</p>}
    </div>
  );
}

function BreakdownTable({ title, buckets, label, rate }: { title: string; buckets: Bucket[]; label: (key: string) => string; rate: number }) {
  if (buckets.length === 0) return null;
  return (
    <section className="mt-10">
      <h2 className="mb-3 text-sm font-semibold text-white/60">{title}</h2>
      <div className="overflow-hidden rounded-2xl border border-white/10">
        {buckets.map((b) => (
          <div key={b.key} className="flex items-center justify-between gap-3 border-b border-white/5 bg-white/[0.03] px-4 py-3 last:border-b-0">
            <div className="min-w-0">
              <p className="truncate text-sm text-white">{label(b.key)}</p>
              <p className="mt-0.5 text-xs text-white/30">
                {b.calls} 次 · 輸入 {formatTokens(b.inputTokens)} · 輸出 {formatTokens(b.outputTokens)}
              </p>
            </div>
            <div className="shrink-0 text-right">
              <p className="text-sm text-white">{formatTwd(b.costUsd, rate)}</p>
              <p className="mt-0.5 text-xs text-white/30">{formatUsd(b.costUsd)}</p>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export default async function UsagePage({ searchParams }: { searchParams: { range?: string | string[] } }) {
  const supabaseConfigured = Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  );
  if (!supabaseConfigured) {
    return (
      <Shell>
        <Notice>Supabase 尚未設定，用量統計無法使用。 · Supabase isn&rsquo;t configured yet.</Notice>
      </Shell>
    );
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return (
      <Shell>
        <Notice>
          請先<Link href="/login" className="underline">登入</Link>才能看用量。
        </Notice>
      </Shell>
    );
  }

  const range = parseRange(searchParams.range);
  const rate = getUsdTwdRate();

  let rows;
  try {
    rows = await fetchUsageRows(supabase, rangeStart(range));
  } catch (err) {
    console.error("[usage] failed to load:", err);
    return (
      <Shell>
        <Notice>
          讀取用量失敗。如果還沒建立 <code className="text-white/70">ai_usage</code> 資料表，請到 Supabase SQL Editor
          執行 <code className="text-white/70">docs/supabase-schema.sql</code> 最後面「AI usage tracking」那一段。
        </Notice>
      </Shell>
    );
  }

  const s = summarize(rows);
  const days = s.byDay.slice(-30);
  const maxDayCost = Math.max(...days.map((d) => d.costUsd), 0);
  const maxDayTokens = Math.max(...days.map((d) => d.inputTokens + d.outputTokens), 1);
  const byCost = maxDayCost > 0;

  return (
    <Shell>
      <nav className="mb-6 flex gap-2">
        {RANGES.map((r) => (
          <Link
            key={r}
            href={`/usage?range=${r}`}
            className={`rounded-full border px-4 py-1.5 text-sm transition-colors ${
              r === range
                ? "border-white/40 bg-white/10 text-white"
                : "border-white/10 text-white/50 hover:border-white/25 hover:text-white/80"
            }`}
          >
            {RANGE_LABEL[r]}
          </Link>
        ))}
      </nav>

      {s.calls === 0 ? (
        <Notice>
          {RANGE_LABEL[range]}還沒有紀錄。從現在開始，聊天、會議、旅行規劃、語音每次用到 Gemini 都會自動記在這裡
          （在建立資料表之前的用量不會有紀錄）。
        </Notice>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Stat label="預估花費" value={formatTwd(s.costUsd, rate)} sub={`${formatUsd(s.costUsd)}（匯率 ${rate}）`} />
            <Stat label="總 token" value={formatTokens(s.totalTokens)} sub={`${s.calls.toLocaleString("en-US")} 次呼叫`} />
            <Stat label="輸入 token" value={formatTokens(s.inputTokens)} />
            <Stat label="輸出 token" value={formatTokens(s.outputTokens)} sub="含 AI 思考過程" />
          </div>

          {s.searchQueries > 0 && (
            <p className="mt-3 text-xs text-white/30">
              Google 搜尋 {s.searchQueries.toLocaleString("en-US")} 次（每月前 5,000 次免費
              {s.searchCostUsd > 0 ? `，超出部分已計入 ${formatUsd(s.searchCostUsd)}` : "，目前未超出"}）
            </p>
          )}
          {s.unpricedCalls > 0 && (
            <p className="mt-2 text-xs text-amber-300/70">
              有 {s.unpricedCalls} 次呼叫用的模型還沒設定單價，token 有算但花費記為 $0 — 請到 lib/usage/pricing.ts 補上。
            </p>
          )}

          {days.length > 1 && (
            <section className="mt-10">
              <h2 className="mb-3 text-sm font-semibold text-white/60">每日{byCost ? "花費" : " token"}</h2>
              <div className="flex h-28 items-end gap-1 rounded-2xl border border-white/10 bg-white/[0.03] p-3">
                {days.map((d) => {
                  const value = byCost ? d.costUsd : d.inputTokens + d.outputTokens;
                  const max = byCost ? maxDayCost : maxDayTokens;
                  return (
                    <div
                      key={d.key}
                      className="flex-1 rounded-sm bg-violet-400/60"
                      style={{ height: `${Math.max(4, (value / max) * 100)}%` }}
                      title={`${d.key} · ${formatTwd(d.costUsd, rate)} · ${formatTokens(d.inputTokens + d.outputTokens)} tokens`}
                    />
                  );
                })}
              </div>
              <div className="mt-1.5 flex justify-between text-[10px] text-white/30">
                <span>{days[0]!.key}</span>
                <span>{days[days.length - 1]!.key}</span>
              </div>
            </section>
          )}

          <BreakdownTable title="依功能" buckets={s.byFeature} label={(k) => FEATURE_LABEL[k] ?? k} rate={rate} />
          <BreakdownTable title="依模型" buckets={s.byModel} label={(k) => k} rate={rate} />

          <section className="mt-10">
            <h2 className="mb-3 text-sm font-semibold text-white/60">最近 15 筆</h2>
            <div className="overflow-hidden rounded-2xl border border-white/10">
              {rows.slice(0, 15).map((r) => (
                <div key={r.id} className="flex items-center justify-between gap-3 border-b border-white/5 bg-white/[0.03] px-4 py-2.5 last:border-b-0">
                  <div className="min-w-0">
                    <p className="truncate text-sm text-white">{FEATURE_LABEL[r.feature] ?? r.feature}</p>
                    <p className="mt-0.5 truncate text-xs text-white/30">
                      {new Date(r.createdAt).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", hour12: false })} · {r.model} ·{" "}
                      {formatTokens(inputTokens(r))} → {formatTokens(outputTokens(r))}
                    </p>
                  </div>
                  <span className="shrink-0 text-sm text-white/60">
                    {r.costUsd === null ? "—" : formatTwd(r.costUsd, rate)}
                  </span>
                </div>
              ))}
            </div>
          </section>
        </>
      )}

      <p className="mt-10 text-xs leading-relaxed text-white/25">
        花費是依 Gemini API 付費方案的公開牌價估算（單價見 lib/usage/pricing.ts），實際帳單以 Google 為準；
        若 API key 在免費方案，實際不收費。即時語音的用量由瀏覽器在通話結束時回報，是以「整場累計值」估算。
      </p>
    </Shell>
  );
}
