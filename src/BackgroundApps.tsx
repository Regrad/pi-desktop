import { AppWindow, ChevronDown, Square, X } from "lucide-react";
import { useEffect, useId, useState } from "react";
import type { BackgroundAppRun } from "../shared/app-testing";
import type { ConversationRecord } from "../shared/types";
import { t } from "./i18n";

export function BackgroundApps({ conversations }: { conversations: ConversationRecord[] }) {
  const [runs, setRuns] = useState<BackgroundAppRun[]>([]);
  const [open, setOpen] = useState(false);
  const [stopping, setStopping] = useState<ReadonlySet<string>>(() => new Set());
  const [failed, setFailed] = useState(false);
  const id = useId();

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

  async function stop(run: BackgroundAppRun) {
    setFailed(false);
    setStopping(current => new Set(current).add(run.id));
    try { await window.piDesktop.stopBackgroundApp(run.id); }
    catch { setFailed(true); }
    finally {
      setStopping(current => {
        const next = new Set(current);
        next.delete(run.id);
        return next;
      });
    }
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
    <section className="background-app-panel" id={id} popover="auto" role="dialog" aria-labelledby={`${id}-heading`}
      onToggle={event => {
        const next = event.currentTarget.matches(":popover-open");
        setOpen(next);
        if (!next) setFailed(false);
      }}>
      <header>
        <h2 id={`${id}-heading`}>{t("Фоновые приложения")}</h2>
        <button className="icon-button" type="button" popoverTarget={id} popoverTargetAction="hide" aria-label={t("Закрыть")}>
          <X size={15} aria-hidden="true" />
        </button>
      </header>
      {failed && <p className="background-app-error" role="alert">{t("Не удалось остановить приложение.")}</p>}
      {runs.length ? <ul className="background-app-runs">
        {runs.map(run => {
          const executable = run.executable.split(/[\\/]/).at(-1) || run.executable;
          const chat = conversations.find(item => item.id === run.conversationId);
          const busy = stopping.has(run.id);
          return <li key={run.id}>
            <div className="background-app-row">
              <AppWindow className="background-app-icon" size={17} aria-hidden="true" />
              <div className="background-app-label">
                <strong title={run.executable}>{executable}</strong>
                {chat && <span title={chat.title}>{chat.title}</span>}
              </div>
              <button className="background-app-stop" type="button" disabled={busy}
                aria-label={t("Остановить {0}", executable)} onClick={() => void stop(run)}>
                <Square size={11} aria-hidden="true" />
                {busy ? t("Остановка…") : t("Остановить")}
              </button>
            </div>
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
