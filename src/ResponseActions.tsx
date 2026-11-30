import { Check, Copy, GitFork, Square, Volume2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { t } from "./i18n";

function speechChunks(markdown: string): string[] {
  const text = markdown.replace(/^[ \t]*(`{3,}|~{3,}).*$/gm, "")
    .replace(/!?\[([^\]]+)\]\([^\s)]+\)/g, "$1")
    .replace(/^[ \t]*(?:#{1,6}|>|[-*])\s+/gm, "")
    .replace(/[`*_]/g, "").replace(/\s+/g, " ").trim();
  return text.match(/.{1,280}(?:\s|$)|.{1,280}/gu)?.map(chunk => chunk.trim()) ?? [];
}

export function useResponseSpeech(chatId: string | undefined, onError: (message: string) => void) {
  const [speaking, setSpeaking] = useState<string>();
  const sequence = useRef(0);
  const active = useRef<string | undefined>(undefined);
  const startTimer = useRef<number | undefined>(undefined);
  const stop = () => {
    sequence.current++;
    window.clearTimeout(startTimer.current);
    if (active.current) window.speechSynthesis?.cancel();
    active.current = undefined;
    setSpeaking(undefined);
  };
  useEffect(() => {
    window.speechSynthesis?.getVoices();
    return stop;
  }, [chatId]);
  function toggle(id: string, markdown: string) {
    const current = active.current;
    stop();
    if (current === id) return;
    const engine = window.speechSynthesis;
    const chunks = speechChunks(markdown);
    if (!engine || typeof SpeechSynthesisUtterance !== "function") { onError(t("Озвучивание недоступно")); return; }
    if (!chunks.length) return;
    const generation = sequence.current;
    active.current = id;
    setSpeaking(id);
    const language = /[а-яё]/iu.test(markdown) ? "ru-RU" : "en-US";
    const voices = engine.getVoices().filter(item => item.localService);
    const voice = voices.find(item => item.lang.toLowerCase().startsWith(language.slice(0, 2)))
      ?? voices.find(item => item.default) ?? voices[0];
    const fail = () => {
      if (sequence.current !== generation) return;
      stop();
      onError(t("Не удалось озвучить ответ"));
    };
    function speak(index: number) {
      if (sequence.current !== generation) return;
      const text = chunks[index];
      if (text === undefined) { active.current = undefined; setSpeaking(undefined); return; }
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = voice?.lang ?? language;
      if (voice) utterance.voice = voice;
      utterance.onstart = () => {
        if (sequence.current === generation) window.clearTimeout(startTimer.current);
      };
      utterance.onend = () => {
        if (sequence.current !== generation) return;
        window.clearTimeout(startTimer.current);
        speak(index + 1);
      };
      utterance.onerror = fail;
      startTimer.current = window.setTimeout(fail, 5000);
      engine.speak(utterance);
    }
    speak(0);
  }
  return { speaking, toggle };
}

export function ResponseActions({ text, speaking, onSpeak, onFork, onError }: {
  text: string; speaking: boolean; onSpeak: () => void; onFork?: () => void; onError: (message: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copyLabel = copied ? t("Ответ скопирован") : t("Копировать ответ");
  const speechLabel = speaking ? t("Остановить озвучивание") : t("Озвучить ответ");
  return <div className="response-actions" role="group" aria-label={t("Действия с ответом")}>
    <button type="button" title={copyLabel} aria-label={copyLabel} onClick={async () => {
      try { await navigator.clipboard.writeText(text); setCopied(true); }
      catch { onError(t("Не удалось скопировать ответ")); }
    }}>{copied ? <Check size={15} /> : <Copy size={15} />}</button>
    <button type="button" title={speechLabel} aria-label={speechLabel} aria-pressed={speaking} onClick={onSpeak}>
      {speaking ? <Square size={14} /> : <Volume2 size={16} />}
    </button>
    <button type="button" title={t("Создать ветку в новом чате")} aria-label={t("Создать ветку в новом чате")} disabled={!onFork} onClick={onFork}>
      <GitFork size={15} />
    </button>
  </div>;
}
