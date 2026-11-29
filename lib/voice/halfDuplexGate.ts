/**
 * Turn-taking for the interpreter on speakerphone ("consecutive" mode).
 *
 * Measured against the real translate model (gemini-3.5-live-translate-
 * preview), two things rule out simply "mute the mic while the AI's audio
 * plays":
 *  - it streams audio continuously, sending all-zero 250 ms chunks when it
 *    has nothing to say, so "audio arrived recently" was always true and
 *    the mic stayed muted for good after the first sentence;
 *  - it translates simultaneously, starting ~0.3 s into the speaker's
 *    sentence, so muting during playback would cut off the rest of what
 *    they're saying.
 *
 * So: captions stream live, but translated audio is held until the speaker
 * pauses, then played while the mic sends silence (so the speaker's own
 * output isn't heard and translated again). When playback (plus a short
 * echo tail) is over, the mic opens and the next utterance starts.
 *
 * Pure and clock-injected so it can be tested; the hook feeds it mic levels
 * and AI audio and does the actual playing.
 */

/** Mic frame RMS (16-bit scale) above this counts as the user speaking.
 * Speech after the browser's noise suppression/AGC is typically 1000+,
 * room noise well under 300. */
export const VOICE_RMS = 500;
/** Speaker counts as paused after this long without voice on the mic. */
export const PAUSE_MS = 800;
/** Fallback if the mic level never drops (noisy room): input transcript
 * quiet this long also counts as a pause. */
export const TRANSCRIPT_PAUSE_MS = 1500;
/** Mic stays muted this long after the last AI audio was played, covering
 * gaps between chunks of one reply. */
export const AI_GAP_MS = 1000;

/** True if a base64 PCM16 chunk has any non-silent sample. */
export function isAudible(int16: Int16Array, threshold = 64): boolean {
  for (let i = 0; i < int16.length; i++) {
    const v = int16[i]!;
    if (v > threshold || v < -threshold) return true;
  }
  return false;
}

export function rms(int16: Int16Array): number {
  if (int16.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < int16.length; i++) sum += int16[i]! * int16[i]!;
  return Math.sqrt(sum / int16.length);
}

export class HalfDuplexGate {
  private lastUserVoiceAt = -Infinity;
  private lastInputTextAt = -Infinity;
  private lastAiAudioAt = -Infinity;
  private released = false;
  private pending = false;
  private muted = false;

  /** An input-transcript fragment arrived (the user is still talking). */
  noteInputText(now: number): void {
    this.lastInputTextAt = now;
  }

  /** Audible AI audio for the current utterance: play now (true) or hold
   * until the user pauses (false). */
  aiAudio(now: number): boolean {
    if (this.released) {
      this.lastAiAudioAt = now;
      return true;
    }
    this.pending = true;
    return false;
  }

  /** Held audio was discarded (e.g. it came from an evicted echo stream). */
  clearPending(): void {
    this.pending = false;
  }

  /**
   * Called for every mic frame. Returns whether to send silence instead of
   * the mic, whether held AI audio should be played now, and whether an
   * utterance just finished (playback over, mic reopening).
   */
  micFrame(
    level: number,
    now: number,
    playerBusy: boolean
  ): { muted: boolean; flush: boolean; utteranceEnded: boolean } {
    // While muted the mic mostly hears our own speaker, not the user.
    if (!this.muted && level > VOICE_RMS) this.lastUserVoiceAt = now;

    let flush = false;
    if (!this.released && this.pending) {
      const micQuiet = now - this.lastUserVoiceAt >= PAUSE_MS;
      const textQuiet =
        this.lastInputTextAt !== -Infinity && now - this.lastInputTextAt >= TRANSCRIPT_PAUSE_MS;
      if (micQuiet || textQuiet) {
        this.released = true;
        this.pending = false;
        this.lastAiAudioAt = now;
        flush = true;
      }
    }

    const muted = this.released && (playerBusy || now - this.lastAiAudioAt < AI_GAP_MS);
    let utteranceEnded = false;
    if (this.muted && !muted) {
      utteranceEnded = true;
      this.released = false;
      this.lastUserVoiceAt = -Infinity;
      this.lastInputTextAt = -Infinity;
    }
    this.muted = muted;
    return { muted, flush, utteranceEnded };
  }
}
