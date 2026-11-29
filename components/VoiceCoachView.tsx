"use client";

import { useDeferredValue, useEffect, useRef, useState } from "react";
import type { CharacterProfile } from "@/types";
import { ChatHeader } from "./ChatHeader";
import { useLiveSession } from "@/hooks/useLiveSession";
import {
  DEFAULT_INTERPRETER_PAIR,
  INTERPRETER_LANGUAGES,
  INTERPRETER_PAIRS,
  pairId,
  parsePairId,
  type InterpreterPairId,
} from "@/lib/voice/interpreterLanguages";

const PAIR_STORAGE_KEY = "interpreter-language-pair";

export function VoiceCoachView({ character }: { character: CharacterProfile }) {
  const interpreter = character.voice.mode === "interpreter";
  // The interpreter is meant for speakerphone, face to face: mute the mic
  // while the translation plays so the speaker's own output isn't sent back
  // and translated again.
  const { status, errorMessage, transcript, connect, disconnect, micMuted } = useLiveSession(
    character.id,
    { muteMicWhileAiSpeaks: interpreter }
  );
  const transcriptEndRef = useRef<HTMLDivElement>(null);

  // Live captions come back in Simplified Chinese (the model's own
  // transcription). Converted here at render time, deliberately not in the
  // hook's onmessage, where an OpenCC call once caused audio stutter (see
  // appendTranscriptFragment). The converter (~1 MB of dictionaries) loads
  // lazily, and the deferred value lets React run conversion after more
  // urgent work. Text with kana is Japanese and left alone, since
  // Simplified->Traditional would rewrite some Japanese kanji.
  const [toTraditional, setToTraditional] = useState<((s: string) => string) | null>(null);
  useEffect(() => {
    let cancelled = false;
    void import("@/lib/text/toTraditional").then((m) => {
      if (!cancelled) setToTraditional(() => m.toTraditionalChinese);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  const shownTranscript = useDeferredValue(transcript);
  const displayText = (text: string) =>
    toTraditional && !/[぀-ヿ]/.test(text) ? toTraditional(text) : text;

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [transcript]);

  const isActive = status === "connecting" || status === "connected";

  const [languagePair, setLanguagePair] = useState<InterpreterPairId>(DEFAULT_INTERPRETER_PAIR);
  useEffect(() => {
    try {
      const saved = localStorage.getItem(PAIR_STORAGE_KEY);
      if (saved) setLanguagePair(pairId(parsePairId(saved)));
    } catch {
      // Storage unavailable (private mode etc.) — keep the default pair.
    }
  }, []);
  const choosePair = (id: InterpreterPairId) => {
    setLanguagePair(id);
    try {
      localStorage.setItem(PAIR_STORAGE_KEY, id);
    } catch {
      // Not remembered across visits, but still used for this session.
    }
  };
  const [langA, langB] = parsePairId(languagePair).map((l) => INTERPRETER_LANGUAGES[l].label);

  const copy = interpreter
    ? {
        live: `● 翻譯中，說${langA}會唸出${langB}，說${langB}會唸出${langA}`,
        echo: "🔊 可以開擴音給對方聽。說完一句停一下，就會播出翻譯；播放時暫停收音，播完再說下一句。",
        empty: "按下方按鈕開始，接著直接開口說。邊說邊顯示字幕，說完停一下就會唸出翻譯。",
        start: "開始翻譯",
        stop: "結束翻譯",
      }
    : {
        live: "● 對話中，直接開口說英文就可以",
        echo: "🎧 請戴耳機使用——用喇叭的話，教練的聲音幾乎一定會被麥克風收回去，導致誤判成你在打斷他、講到一半被切斷，或聲音聽起來忽快忽慢。",
        empty: "按下方按鈕開始，教練會先打招呼並問你今天想練什麼。",
        start: "開始對話",
        stop: "結束對話",
      };

  return (
    <div className="flex min-h-dvh flex-col bg-ink-950">
      <ChatHeader character={character} />

      <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 px-4 py-6">
        {interpreter && (
          <div role="group" aria-label="翻譯語言" className="flex flex-wrap justify-center gap-2">
            {INTERPRETER_PAIRS.map((pair) => {
              const id = pairId(pair);
              const selected = id === languagePair;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={selected}
                  disabled={isActive}
                  onClick={() => choosePair(id)}
                  className={`min-h-11 rounded-full px-4 text-sm font-medium transition-colors disabled:cursor-not-allowed ${
                    selected
                      ? "bg-white text-ink-950"
                      : "border border-white/15 text-white/70 hover:bg-white/10 disabled:opacity-40"
                  }`}
                >
                  {INTERPRETER_LANGUAGES[pair[0]].label} ⇄ {INTERPRETER_LANGUAGES[pair[1]].label}
                </button>
              );
            })}
          </div>
        )}
        <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 text-center text-sm">
          {status === "idle" && <span className="text-white/40">準備好後點下方按鈕開始</span>}
          {status === "connecting" && <span className="text-white/40">連線中…</span>}
          {status === "connected" && (
            <span className={`font-medium ${micMuted ? "text-sky-300" : "text-emerald-300"}`}>
              {micMuted ? "🔊 播放翻譯中，暫停收音…" : copy.live}
            </span>
          )}
          {status === "closed" && <span className="text-white/40">對話已結束</span>}
          {status === "error" && errorMessage && <span className="text-red-300">{errorMessage}</span>}
        </div>

        <p className={`text-center text-xs ${interpreter ? "text-white/50" : "text-amber-300/80"}`}>
          {copy.echo}
        </p>

        {transcript.length > 0 && (
          <div className="flex flex-col gap-2">
            {shownTranscript.map((entry, i) => (
              <div
                key={i}
                className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-4 py-2.5 text-[15px] leading-relaxed ${
                  entry.role === "user"
                    ? "self-end rounded-br-sm bg-white text-ink-950"
                    : "self-start rounded-bl-sm border border-white/10 bg-white/[0.05] text-white/90"
                }`}
              >
                {interpreter && (
                  <span
                    className={`mb-0.5 block text-[11px] font-medium ${
                      entry.role === "user" ? "text-ink-950/50" : "text-emerald-300/80"
                    }`}
                  >
                    {entry.role === "user" ? "原文" : "翻譯"}
                  </span>
                )}
                {displayText(entry.text)}
              </div>
            ))}
            <div ref={transcriptEndRef} />
          </div>
        )}

        {transcript.length === 0 && status === "idle" && (
          <p className="mt-4 text-center text-sm text-white/30">
            {copy.empty}
          </p>
        )}
      </div>

      <div className="safe-bottom flex flex-col items-center gap-2 border-t border-white/10 bg-ink-950/80 py-6 backdrop-blur-md">
        <button
          type="button"
          onClick={isActive ? disconnect : () => connect(interpreter ? { languagePair } : undefined)}
          disabled={status === "connecting"}
          className={`flex h-20 w-20 items-center justify-center rounded-full text-sm font-medium text-white shadow-lg transition-transform active:scale-95 disabled:cursor-not-allowed ${
            status === "connected"
              ? "animate-pulse bg-red-500 hover:bg-red-400"
              : status === "connecting"
                ? "bg-white/20"
                : "bg-emerald-500 hover:bg-emerald-400"
          }`}
        >
          {status === "connected" ? copy.stop : status === "connecting" ? "連線中…" : copy.start}
        </button>
      </div>
    </div>
  );
}
