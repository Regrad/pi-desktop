import { AppWindow, ChevronDown, Eye, Square, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { BackgroundAppRun } from "../shared/app-testing";
import type { ConversationRecord } from "../shared/types";
import { t } from "./i18n";

export function BackgroundApps({ conversations }: { conversations: ConversationRecord[] }) {
  const [runs, setRuns] = useState<BackgroundAppRun[]>([]);
  const [open, setOpen] = useState(false);
  const [thumbnails, setThumbnails] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [stopping, setStopping] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState<"preview" | "stop">();
  const id = useId();
  const panel = useRef<HTMLElement>(null);
  const runIds = runs.map(run => run.id).join(",");

  useEffect(() => {
    let active = true;
    let updated = false;
    const unsubscribe = window.piDesktop.onBackgroundAppRunsChanged(next => {
      updated = true;
      setRuns(next);
    });
    void window.piDesktop.getBackgroundAppRuns().then(initial => {
      if (active && !updated) setRuns(initial);
    }).catch(() => {});
    return () => { active = false; unsubscribe(); };
  }, []);

  useEffect(() => {
    const request = window.piDesktop.getBackgroundAppThumbnail;
    const root = panel.current;
    const ids = open ? runIds.split(",").filter(Boolean) : [];
    setThumbnails(current => [...current.keys()].every(id => ids.includes(id)) ? current
      : new Map([...current].filter(([id]) => ids.includes(id))));
    if (!request || !root || !ids.length) return;

    const visible = new Set<string>();
    const retryAt = new Map<string, number>();
    let active = true;
    let pending = false;
    let index = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (delay: number) => {
      clearTimeout(timer);
      if (active && !pending && visible.size && document.visibilityState === "visible") timer = setTimeout(() => void refresh(), delay);
    };
    const refresh = async () => {
      if (!active || pending || document.visibilityState !== "visible" || !root.matches(":popover-open")) return;
      const now = performance.now();
      const eligible = ids.map((_, offset) => ids[(index + offset) % ids.length]).find(id => visible.has(id) && (retryAt.get(id) ?? 0) <= now);
      if (!eligible) { schedule(600); return; }
      index = (ids.indexOf(eligible) + 1) % ids.length;
      pending = true;
      const result = await request(eligible).catch(() => undefined);
      pending = false;
      if (!active) return;
      if (result) {
        if (result.status !== "frame") retryAt.set(eligible, performance.now() + (result.status === "waiting" ? 2000 : 4000));
        setThumbnails(current => {
          const frame = result.status === "frame" ? result.data : undefined;
          if (current.get(eligible) === frame) return current;
          const next = new Map(current);
          if (frame) next.set(eligible, frame);
          else next.delete(eligible);
          return next;
        });
      }
      schedule(600);
    };
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const runId = (entry.target as HTMLElement).dataset.backgroundRun;
        if (!runId) continue;
        if (entry.isIntersecting) visible.add(runId);
        else visible.delete(runId);
      }
      schedule(0);
    }, { root });
    root.querySelectorAll("[data-background-run]").forEach(row => observer.observe(row));
    const refreshVisibility = () => schedule(0);
    document.addEventListener("visibilitychange", refreshVisibility);
    return () => {
      active = false;
      clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener("visibilitychange", refreshVisibility);
    };
  }, [open, runIds]);

  async function stop(run: BackgroundAppRun) {
    setError(undefined);
    setStopping(current => new Set(current).add(run.id));
    try { await window.piDesktop.stopBackgroundApp(run.id); }
    catch { setError("stop"); }
    finally {
      setStopping(current => {
        const next = new Set(current);
        next.delete(run.id);
        return next;
      });
    }
  }

  async function show(run: BackgroundAppRun) {
    setError(undefined);
    try { await window.piDesktop.showBackgroundApp(run.id); }
    catch { setError("preview"); }
  }

  if (!runs.length && !open) return null;
  return <>
    <button className="background-app-trigger" type="button" popoverTarget={id}
      aria-controls={id} aria-expanded={open} aria-label={t("Фоновые приложения: {0}", runs.length)}>
      <AppWindow size={15} aria-hidden="true" />
      <span>{t("В фоне")}</span>
      <span className="background-app-count">{runs.length}</span>
      <ChevronDown size={12} aria-hidden="true" />
    </button>
    <section className="background-app-panel" id={id} popover="auto" role="dialog" aria-labelledby={`${id}-heading`} ref={panel}
      onToggle={event => {
        const next = event.currentTarget.matches(":popover-open");
        setOpen(next);
        if (!next) setError(undefined);
      }}>
      <header>
        <h2 id={`${id}-heading`}>{t("Фоновые приложения")}</h2>
        <button className="icon-button" type="button" popoverTarget={id} popoverTargetAction="hide" aria-label={t("Закрыть")}>
          <X size={15} aria-hidden="true" />
        </button>
      </header>
      {error && <p className="background-app-error" role="alert">
        {error === "preview" ? t("Не удалось открыть просмотр.") : t("Не удалось остановить приложение.")}
      </p>}
      {runs.length ? <ul className="background-app-runs">
        {runs.map(run => {
          const executable = run.executable.split(/[\\/]/).at(-1) || run.executable;
          const chat = conversations.find(item => item.id === run.conversationId);
          const busy = stopping.has(run.id);
          const thumbnail = thumbnails.get(run.id);
          return <li key={run.id} data-background-run={run.id}>
            <div className="background-app-row">
              <AppWindow className="background-app-icon" size={17} aria-hidden="true" />
              <div className="background-app-label">
                <strong title={run.executable}>{executable}</strong>
                {chat && <span title={chat.title}>{chat.title}</span>}
              </div>
              <div className="background-app-actions">
                <button className="background-app-show" type="button" disabled={busy}
                  aria-label={t("Показать окно")} title={t("Показать окно")} onClick={() => void show(run)}>
                  <Eye size={14} aria-hidden="true" />
                </button>
                <button className="background-app-stop" type="button" disabled={busy}
                  aria-label={t("Остановить {0}", executable)} onClick={() => void stop(run)}>
                  <Square size={11} aria-hidden="true" />
                  {busy ? t("Остановка…") : t("Остановить")}
                </button>
              </div>
            </div>
            {thumbnail && <button className="background-app-thumbnail" type="button" disabled={busy}
              aria-label={t("Показать окно {0}", executable)} title={t("Показать окно")} onClick={() => void show(run)}>
              <img src={`data:image/png;base64,${thumbnail}`} alt="" draggable={false} />
            </button>}
            <details className="background-app-processes">
              <summary>{t("Процессы · {0}", run.processes.length)}</summary>
              <ul>
                {run.processes.map(process => <li key={process.pid}>
                  <span title={process.name ?? undefined}>{process.name ?? "—"}</span>
                  <span>PID {process.pid}</span>
                </li>)}
              </ul>
            </details>
          </li>;
        })}
      </ul> : <p className="background-app-empty" role="status">{t("Сейчас ни одно приложение не запущено в фоне.")}</p>}
    </section>
  </>;
}
