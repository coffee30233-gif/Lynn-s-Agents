"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { GoogleGenAI, Modality, StartSensitivity, EndSensitivity, type UsageMetadata } from "@google/genai";
import { LiveAudioPlayer } from "@/lib/audio/liveAudioPlayer";
import { LiveUsageTracker } from "@/lib/usage/liveTracker";
import { joinTranscriptText } from "@/lib/voice/transcriptJoin";
import { InterpreterRouter } from "@/lib/voice/interpreterRouter";
import { HalfDuplexGate, isAudible, rms } from "@/lib/voice/halfDuplexGate";

/**
 * Live API connection hook — mic capture, streaming playback, and the
 * WebSocket lifecycle for real-time voice conversation with a character.
 * Ported from a working implementation (coffee30233-gif/Speakflow-AI,
 * "聊聊教練") that was confirmed against real devices; kept as close to that
 * proven shape as possible rather than re-deriving the Live API details.
 */

const LIVE_MODEL_ID = "gemini-3.1-flash-live-preview";
const INPUT_SAMPLE_RATE = 16000;
const OUTPUT_SAMPLE_RATE = 24000;
const LIVE_VOICE_NAME = "Kore";

export type LiveSessionStatus = "idle" | "connecting" | "connected" | "error" | "closed";

interface TranscriptEntry {
  role: "user" | "coach";
  text: string;
  /** Which session produced it (interpreter streams); fragments only merge
   * within the same source, so two streams never share a bubble. */
  source?: number;
}

interface LiveServerMessage {
  serverContent?: {
    modelTurn?: {
      parts?: { inlineData?: { mimeType?: string; data?: string } }[];
    };
    interrupted?: boolean;
    turnComplete?: boolean;
    inputTranscription?: { text?: string; languageCode?: string };
    outputTranscription?: { text?: string };
  };
  usageMetadata?: UsageMetadata;
}

interface UseLiveSessionResult {
  status: LiveSessionStatus;
  errorMessage: string | null;
  transcript: TranscriptEntry[];
  /** languagePair is only used by interpreter characters (e.g. "zh-TW:ja"). */
  connect: (options?: { languagePair?: string }) => Promise<void>;
  /** True while the mic is muted because the AI's audio is playing (only with muteMicWhileAiSpeaks). */
  micMuted: boolean;
  disconnect: () => Promise<void>;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  let binary = "";
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

/**
 * How long after the AI's last audio sample the mic stays muted — covers the
 * speaker's ring-out and room echo, which otherwise arrive just after
 * playback "ends" and get picked up as a new utterance.
 */
const ECHO_TAIL_SECONDS = 0.6;

function base64ToInt16(base64: string): Int16Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Int16Array(bytes.buffer, 0, bytes.length >> 1);
}

/** One translate-model stream, as returned by /api/live/token for interpreters. */
interface TranslatorToken {
  token: string;
  model: string;
  apiVersion: string;
  target: string;
}

interface UseLiveSessionOptions {
  /**
   * Turn-taking for speakerphone use (see lib/voice/halfDuplexGate.ts):
   * the AI's audio is held until the user pauses, then played while the mic
   * sends silence (plus ECHO_TAIL_SECONDS after), so the AI's own voice from
   * the speaker is never sent back to Gemini. Trade-off: the user can't
   * talk over the AI — anything said during playback is dropped. Right for
   * an interpreter (one line at a time), wrong for a conversation partner
   * you want to be able to interrupt.
   */
  muteMicWhileAiSpeaks?: boolean;
}

export function useLiveSession(
  characterId: string,
  { muteMicWhileAiSpeaks = false }: UseLiveSessionOptions = {}
): UseLiveSessionResult {
  const [status, setStatus] = useState<LiveSessionStatus>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([]);

  /** Usually one session; an interpreter runs one per translation direction,
   * all fed the same mic audio. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sessionsRef = useRef<any[]>([]);
  const audioContextRef = useRef<AudioContext | null>(null);
  const workletNodeRef = useRef<AudioWorkletNode | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const playerRef = useRef<LiveAudioPlayer | null>(null);
  /** Speakerphone turn-taking (only with muteMicWhileAiSpeaks). */
  const gateRef = useRef<HalfDuplexGate | null>(null);
  /** AI audio the gate is holding until the user pauses. */
  const pendingAudioRef = useRef<string[]>([]);
  /** Interpreter only: which translate stream may be heard (see interpreterRouter.ts). */
  const routerRef = useRef<InterpreterRouter | null>(null);
  /** Output the router said to "hold", per stream, for the current utterance. */
  const heldRef = useRef(new Map<number, { text: string[]; audio: string[] }>());
  const micMutedRef = useRef(false);
  const [micMuted, setMicMuted] = useState(false);
  /** Accumulates this session's transcript so it can be saved on disconnect. */
  const transcriptRef = useRef<TranscriptEntry[]>([]);
  const saveTriggeredRef = useRef(false);
  /** Token usage for the /usage dashboard, one tracker per Live session
   * (indexed like sessionsRef) — each reports itself once when it ends. */
  const usageRef = useRef<{ model: string; tracker: LiveUsageTracker }[]>([]);

  /**
   * Live API transcript messages arrive as fragments (not full sentences).
   * Merge consecutive fragments from the same speaker into one bubble
   * instead of opening a new one per fragment, which reads like a normal
   * chat instead of a broken stream.
   *
   * Deliberately does NOT run Simplified->Traditional conversion here.
   * That used to live in this function — even reduced to per-fragment
   * (not per-whole-bubble) conversion, it was still a synchronous OpenCC
   * call inside the same onmessage callback that schedules audio chunk
   * playback, and real-device testing traced the reported stutter/echo
   * regression directly to this function once it was added. Live captions
   * during the call may occasionally show Simplified as a result; the
   * saved transcript is converted server-side instead (see
   * app/api/live/save-transcript/route.ts), where it can't affect the live
   * call at all. Audio reliability during an active call matters more than
   * the live caption's script.
   */
  const appendTranscriptFragment = useCallback(
    (role: "user" | "coach", text: string, source?: number) => {
      const sameBubble = (e: TranscriptEntry | undefined) =>
        !!e && e.role === role && e.source === source;

      setTranscript((prev) => {
        const last = prev[prev.length - 1];
        if (sameBubble(last)) {
          return [...prev.slice(0, -1), { ...last!, text: joinTranscriptText(last!.text, text) }];
        }
        return [...prev, { role, text, source }];
      });

      const lastRef = transcriptRef.current[transcriptRef.current.length - 1];
      if (sameBubble(lastRef)) {
        lastRef!.text = joinTranscriptText(lastRef!.text, text);
      } else {
        transcriptRef.current.push({ role, text, source });
      }
    },
    []
  );

  /** Removes the trailing translation bubble from `source` — used when an
   * interpreter stream turns out to have been echoing the speaker. */
  const dropLastFromSource = useCallback((source: number) => {
    const drop = (list: TranscriptEntry[]) => {
      const last = list[list.length - 1];
      return last && last.role === "coach" && last.source === source ? list.slice(0, -1) : list;
    };
    setTranscript((prev) => drop(prev));
    transcriptRef.current = drop(transcriptRef.current);
  }, []);

  const stopMic = useCallback(() => {
    workletNodeRef.current?.disconnect();
    workletNodeRef.current = null;
    micStreamRef.current?.getTracks().forEach((track) => track.stop());
    micStreamRef.current = null;
    void audioContextRef.current?.close();
    audioContextRef.current = null;
  }, []);

  const startMic = useCallback(async () => {
    const audioContext = new AudioContext({ sampleRate: INPUT_SAMPLE_RATE });
    audioContextRef.current = audioContext;

    await audioContext.audioWorklet.addModule("/worklets/pcm-recorder-processor.js");

    const micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        sampleRate: INPUT_SAMPLE_RATE,
        // Without these, the coach's own voice from the speaker is prone to
        // being picked back up by the mic, which Gemini's voice-activity
        // detection can misread as the user interrupting — cutting the
        // coach off mid-sentence. Not a full fix (headphones are the real
        // fix — see the UI hint), just a mitigation.
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    micStreamRef.current = micStream;

    const source = audioContext.createMediaStreamSource(micStream);
    const workletNode = new AudioWorkletNode(audioContext, "pcm-recorder-processor");
    workletNodeRef.current = workletNode;

    workletNode.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
      const sessions = sessionsRef.current;
      if (sessions.length === 0) return;
      let chunk = event.data;
      const gate = gateRef.current;
      if (gate) {
        const { muted, flush, utteranceEnded } = gate.micFrame(
          rms(new Int16Array(event.data)),
          performance.now(),
          playerRef.current?.isPlaying(ECHO_TAIL_SECONDS) ?? false
        );
        if (flush) {
          // The user paused: play the translation held so far.
          for (const a of pendingAudioRef.current) void playerRef.current?.enqueueChunk(a);
          pendingAudioRef.current = [];
        }
        if (utteranceEnded) {
          // Translation finished playing: whatever's said next is a new
          // utterance, possibly in the other language.
          routerRef.current?.reset();
          heldRef.current.clear();
        }
        if (muted !== micMutedRef.current) {
          micMutedRef.current = muted;
          setMicMuted(muted);
        }
        // Send silence rather than nothing, so the audio stream (and
        // Gemini's voice-activity detection timing) stays continuous.
        if (muted) chunk = new ArrayBuffer(chunk.byteLength);
      }
      const base64Audio = arrayBufferToBase64(chunk);
      for (const session of sessions) {
        try {
          session.sendRealtimeInput({
            audio: { data: base64Audio, mimeType: `audio/pcm;rate=${INPUT_SAMPLE_RATE}` },
          });
        } catch (err) {
          console.error("[useLiveSession] failed to send audio chunk:", err);
        }
      }
    };

    source.connect(workletNode);
    // Deliberately not connected to audioContext.destination — we're only
    // capturing to send, not playing the user's own mic back to them.
  }, [muteMicWhileAiSpeaks]);

  /** Non-React-state teardown, shared by disconnect(), onclose, and the
   * unmount cleanup below — the unmount case specifically must not call
   * setState (component's already gone), so this stays state-free. */
  const closeConnection = useCallback(() => {
    stopMic();
    playerRef.current?.close();
    playerRef.current = null;
    // Cleared before closing: each close() fires that session's onclose,
    // which calls back into here, and the empty list makes that a no-op.
    const sessions = sessionsRef.current;
    sessionsRef.current = [];
    for (const session of sessions) {
      try {
        session.close();
      } catch (err) {
        console.error("[useLiveSession] error closing session:", err);
      }
    }
    // Idempotent per stream, so the repeated calls from every session's
    // onclose are harmless.
    for (const { model, tracker } of usageRef.current) tracker.report("voice", model);
  }, [stopMic]);

  const saveTranscript = useCallback(async () => {
    if (saveTriggeredRef.current) return;
    saveTriggeredRef.current = true;

    const turns = transcriptRef.current;
    if (turns.length === 0) return;

    try {
      await fetch("/api/live/save-transcript", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ characterId, transcript: turns }),
      });
    } catch (err) {
      console.error("[useLiveSession] failed to save transcript:", err);
    }
  }, [characterId]);

  const connect = useCallback(async (options?: { languagePair?: string }) => {
    setStatus("connecting");
    setErrorMessage(null);
    setTranscript([]);
    transcriptRef.current = [];
    saveTriggeredRef.current = false;
    gateRef.current = muteMicWhileAiSpeaks ? new HalfDuplexGate() : null;
    pendingAudioRef.current = [];
    micMutedRef.current = false;
    setMicMuted(false);
    usageRef.current = [];

    try {
      const tokenRes = await fetch("/api/live/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ characterId, languagePair: options?.languagePair }),
      });
      const tokenJson = await tokenRes.json();
      if (!tokenRes.ok) {
        throw new Error(tokenJson?.error ?? "無法取得連線憑證");
      }

      // One tracker per Live session: an interpreter runs one translate
      // stream per direction, a normal coach exactly one.
      const usageTranslators: TranslatorToken[] | undefined = tokenJson.translators;
      usageRef.current = (usageTranslators ?? [{ model: LIVE_MODEL_ID }]).map((t) => ({
        model: t.model,
        tracker: new LiveUsageTracker(),
      }));

      const player = new LiveAudioPlayer(OUTPUT_SAMPLE_RATE);
      playerRef.current = player;

      // Shared by every session. With several (interpreter), they all hear
      // the same mic, so only the first one's input transcript is kept —
      // otherwise each utterance would show up once per session.
      const handleMessage = (message: LiveServerMessage, sessionIndex: number) => {
        // Each stream has its own running totals (and, for an interpreter,
        // its own billable model), so usage is tracked per session index.
        usageRef.current[sessionIndex]?.tracker.observe(message.usageMetadata);
        const content = message.serverContent;

        // User interrupted the AI mid-reply — stop whatever's queued so
        // old and new replies don't overlap.
        const router = routerRef.current;

        if (content?.interrupted) {
          // With several streams, only the one being heard may cut playback.
          if (!router || router.isOwner(sessionIndex)) player.interrupt();
          return;
        }

        const gate = gateRef.current;
        const play = (texts: string[], audio: string[], source: number | undefined) => {
          for (const t of texts) appendTranscriptFragment("coach", t, source);
          for (const a of audio) {
            if (!gate || gate.aiAudio(performance.now())) void player.enqueueChunk(a);
            else pendingAudioRef.current.push(a);
          }
        };

        if (content?.inputTranscription?.text) {
          const { text, languageCode } = content.inputTranscription;
          // Every session transcribes the same mic: show only the first
          // one's, but let the router weigh them all for the language.
          if (sessionIndex === 0) appendTranscriptFragment("user", text);
          gate?.noteInputText(performance.now());
          const evicted = router?.onInput(text, languageCode, performance.now(), sessionIndex) ?? null;
          if (router && evicted !== null) {
            // That stream was repeating the speaker's own language — stop
            // what it queued and remove its text, then play what the right
            // stream produced meanwhile, so its translation isn't cut short.
            player.interrupt();
            pendingAudioRef.current = [];
            gate?.clearPending();
            dropLastFromSource(evicted);
            heldRef.current.delete(evicted);
            for (const [i, held] of heldRef.current) {
              if (router.route(i) === "play") play(held.text, held.audio, i);
            }
            heldRef.current.clear();
          }
        }

        const texts = content?.outputTranscription?.text ? [content.outputTranscription.text] : [];
        // The translate model streams audio nonstop, all-zero chunks when it
        // has nothing to say. Those are skipped: they'd keep the player
        // "busy" forever and claim the router's ownership with silence.
        const audio = (content?.modelTurn?.parts ?? []).flatMap((p) =>
          p.inlineData?.data && isAudible(base64ToInt16(p.inlineData.data)) ? [p.inlineData.data] : []
        );
        if (texts.length === 0 && audio.length === 0) return;

        if (!router) {
          play(texts, audio, undefined);
          return;
        }

        // Interpreter: only the stream translating this utterance is heard
        // (see lib/voice/interpreterRouter.ts).
        const decision = router.route(sessionIndex);
        if (decision === "play") {
          play(texts, audio, sessionIndex);
        } else if (decision === "hold") {
          const held = heldRef.current.get(sessionIndex) ?? { text: [], audio: [] };
          held.text.push(...texts);
          held.audio.push(...audio);
          heldRef.current.set(sessionIndex, held);
        }
      };

      let openCount = 0;
      const callbacksFor = (sessionIndex: number, total: number) => ({
        onopen: () => {
          openCount += 1;
          if (openCount === total) setStatus("connected");
        },
        onmessage: (message: LiveServerMessage) => handleMessage(message, sessionIndex),
        onerror: (e: { message?: string }) => {
          setErrorMessage(e?.message ?? "連線發生錯誤");
          setStatus("error");
        },
        onclose: (e?: { code?: number; reason?: string }) => {
          // Empty list = we closed it ourselves (disconnect, or teardown
          // after another session dropped); nothing more to report.
          if (sessionsRef.current.length === 0) return;
          if (e?.code !== undefined && e.code !== 1000) {
            setErrorMessage(`連線中斷（${e.code}${e.reason ? `：${e.reason}` : ""}）`);
            setStatus("error");
          } else {
            setStatus("closed");
          }
          // Close might be Gemini hanging up rather than the user pressing
          // "end call" — clean up the mic/player and save regardless. With
          // several sessions, one dropping ends them all: an interpreter
          // left translating in only one direction would just be confusing.
          closeConnection();
          void saveTranscript();
        },
      });

      const translators: TranslatorToken[] | undefined = tokenJson.translators;
      routerRef.current = translators ? new InterpreterRouter(translators.map((t) => t.target)) : null;
      heldRef.current.clear();
      if (translators) {
        // Interpreter on the dedicated translate model. Target language,
        // instruction and transcription are locked into each token server-
        // side (lib/voice/translateToken.ts); repeated here only because the
        // SDK's connect() needs a config. That model takes no voice or VAD
        // settings.
        const results = await Promise.allSettled(
          translators.map((t, i) =>
            new GoogleGenAI({ apiKey: t.token, httpOptions: { apiVersion: t.apiVersion } }).live.connect({
              model: t.model,
              config: {
                responseModalities: [Modality.AUDIO],
                inputAudioTranscription: {},
                outputAudioTranscription: {},
              },
              callbacks: callbacksFor(i, translators.length),
            })
          )
        );
        // Kept even if one failed, so the catch below closes the ones that
        // did connect instead of leaving them open.
        sessionsRef.current = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
        const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
        if (failed) throw failed.reason;
      } else {
        const ai = new GoogleGenAI({ apiKey: tokenJson.token });
        const systemInstruction: string = tokenJson.systemInstruction;

        const session = await ai.live.connect({
          model: LIVE_MODEL_ID,
          config: {
            responseModalities: [Modality.AUDIO],
            systemInstruction,
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: LIVE_VOICE_NAME },
              },
            },
            // Gemini Live defaults to HIGH voice-activity-detection sensitivity
            // (per the SDK's own docs — Vertex/Enterprise defaults to LOW, but
            // Gemini Live defaults to HIGH), which is quick to misread the
            // coach's own voice leaking back through the mic as the user
            // interrupting. LOW makes it require a clearer signal before
            // deciding someone's actually speaking — reduces false triggers
            // from echo, though headphones are still the real fix (see the UI
            // hint) since this can't fully compensate for physical echo.
            realtimeInputConfig: {
              automaticActivityDetection: {
                startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_LOW,
                endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_LOW,
              },
            },
          },
          callbacks: callbacksFor(0, 1),
        });
        sessionsRef.current = [session];
      }
      await startMic();
    } catch (err) {
      console.error("[useLiveSession] connect failed:", err);
      // Don't leave a half-open setup behind (player, mic, or one of the
      // interpreter's sessions that did connect).
      closeConnection();
      setErrorMessage(err instanceof Error ? err.message : "連線失敗");
      setStatus("error");
    }
  }, [
    characterId,
    muteMicWhileAiSpeaks,
    appendTranscriptFragment,
    dropLastFromSource,
    startMic,
    closeConnection,
    saveTranscript,
  ]);

  const disconnect = useCallback(async () => {
    closeConnection();
    setStatus("closed");
    await saveTranscript();
  }, [closeConnection, saveTranscript]);

  /**
   * Covers navigating away in-app without pressing "結束對話" (e.g. tapping
   * the back arrow or a nav link while still connected) — that unmounts
   * this component, which the explicit disconnect() button click never
   * runs. Deliberately does not touch React state (component's gone by the
   * time this fires); just tears down the connection and fires the save.
   */
  useEffect(() => {
    return () => {
      if (sessionsRef.current.length > 0 || micStreamRef.current) {
        closeConnection();
        void saveTranscript();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Covers closing the tab, refreshing, or backgrounding the app entirely
   * (the PWA case) — "pagehide" is the mobile-Safari-reliable equivalent of
   * beforeunload. A regular fetch() can get cancelled mid-flight when the
   * page is torn down, so this uses sendBeacon, which is built for exactly
   * this "last request as the page dies" case.
   */
  useEffect(() => {
    function handlePageHide() {
      for (const { model, tracker } of usageRef.current) tracker.report("voice", model);
      if (saveTriggeredRef.current) return;
      const turns = transcriptRef.current;
      if (turns.length === 0) return;
      saveTriggeredRef.current = true;
      const blob = new Blob([JSON.stringify({ characterId, transcript: turns })], {
        type: "application/json",
      });
      navigator.sendBeacon("/api/live/save-transcript", blob);
    }
    window.addEventListener("pagehide", handlePageHide);
    return () => window.removeEventListener("pagehide", handlePageHide);
  }, [characterId]);

  return { status, errorMessage, transcript, connect, disconnect, micMuted };
}
