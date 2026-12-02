import type { ModalityTokenCount, UsageMetadata } from "@google/genai";

/**
 * Live API sessions run in the browser (direct WebSocket to Gemini with an
 * ephemeral token), so the server never sees their token usage — the hooks
 * feed each message's usageMetadata in here and report one summary row to
 * /api/usage/live when the session ends.
 *
 * Assumes usageMetadata counts are cumulative over the session, so the last
 * (largest) value per field is the session total — summing every message
 * would double-count a running total. UNVERIFIED against the real API: if
 * the Live API turns out to send per-turn deltas instead, switch merge()
 * from Math.max to addition. Compare a session's row on /usage with AI
 * Studio's usage page once to confirm.
 */

export type LiveUsageSnapshot = Pick<
  UsageMetadata,
  "promptTokenCount" | "responseTokenCount" | "thoughtsTokenCount" | "toolUsePromptTokenCount" | "cachedContentTokenCount"
> & {
  promptTokensDetails?: ModalityTokenCount[];
  responseTokensDetails?: ModalityTokenCount[];
};

function maxDetails(a: ModalityTokenCount[] | undefined, b: ModalityTokenCount[] | undefined) {
  if (!b) return a;
  const byModality = new Map<string, number>();
  for (const d of [...(a ?? []), ...b]) {
    if (!d.modality) continue;
    byModality.set(d.modality, Math.max(byModality.get(d.modality) ?? 0, d.tokenCount ?? 0));
  }
  return [...byModality].map(([modality, tokenCount]) => ({ modality, tokenCount })) as ModalityTokenCount[];
}

const maxNum = (a?: number, b?: number) => (b === undefined ? a : Math.max(a ?? 0, b));

export class LiveUsageTracker {
  private snapshot: LiveUsageSnapshot | null = null;
  private reported = false;

  observe(usage: UsageMetadata | undefined) {
    if (!usage) return;
    const s = this.snapshot ?? {};
    this.snapshot = {
      promptTokenCount: maxNum(s.promptTokenCount, usage.promptTokenCount),
      responseTokenCount: maxNum(s.responseTokenCount, usage.responseTokenCount),
      thoughtsTokenCount: maxNum(s.thoughtsTokenCount, usage.thoughtsTokenCount),
      toolUsePromptTokenCount: maxNum(s.toolUsePromptTokenCount, usage.toolUsePromptTokenCount),
      cachedContentTokenCount: maxNum(s.cachedContentTokenCount, usage.cachedContentTokenCount),
      promptTokensDetails: maxDetails(s.promptTokensDetails, usage.promptTokensDetails),
      responseTokensDetails: maxDetails(s.responseTokensDetails, usage.responseTokensDetails),
    };
  }

  /** Sends the session total once; later calls are no-ops. Safe to call from
   * a pagehide handler (sendBeacon) or a normal close path. */
  report(feature: "voice" | "meeting-live", model: string) {
    if (this.reported || !this.snapshot) return;
    this.reported = true;
    const body = JSON.stringify({ feature, model, usage: this.snapshot });
    try {
      if (typeof navigator !== "undefined" && navigator.sendBeacon) {
        if (navigator.sendBeacon("/api/usage/live", new Blob([body], { type: "application/json" }))) return;
      }
      void fetch("/api/usage/live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        keepalive: true,
      });
    } catch (err) {
      console.error("[usage] failed to report live usage:", err);
    }
  }

  reset() {
    this.snapshot = null;
    this.reported = false;
  }
}
