import { ArrowDown, Bot, Square } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ChatHistoryPage, ChatHistoryRequest } from "../shared/chat-history";
import type { ChatAgentView } from "../shared/chat-agents";
import type { JsonObject } from "../shared/types";
import { ChatTimeline } from "./ChatTimeline";
import { VirtualFilm } from "./VirtualFilm";
import { TranscriptFold } from "./TranscriptFold";
import { buildTranscriptDisplay, currentTranscriptFold, historyTimeline, mergeTranscriptMessages, resultMessagePayload,
  transcriptMarks, transcriptRowKey, type ToolActivity, type TranscriptDisplayItem, type TranscriptTimelineItem } from "./chat-transcript";
import { createTranscriptTools, describeTranscriptFold, indexTranscriptTools } from "./transcript-tools";
import { WebCitations, indexWebCitations } from "./WebSearchSources";
import { getLanguage, t } from "./i18n";

type RenderItem = Parameters<typeof TranscriptFold>[0]["renderItem"];

export interface AgentTranscriptRenderState {
  id: string;
  tools: ReturnType<typeof createTranscriptTools>;
  inspections: ReturnType<typeof indexTranscriptTools>["inspections"];
  streaming: JsonObject | null;
}

export function TokenSpeedStatus({ text = "⚡ TPS: —", agent }: {
  text?: string;
  agent?: { label: string; model: string; running: boolean };
}) {
  if (!agent) return <span className="status-item status-tokens" title={text}><span>{text}</span></span>;

  const { running, label, model } = agent;
  const measurement = text.match(/^⚡ (Средний )?TPS: (\d+(?:\.\d+)?) tok\/s$/);
  const average = Boolean(measurement?.[1]);
  const speed = running !== average ? measurement?.[2] : undefined;
  const formattedSpeed = speed && getLanguage() === "ru" ? speed.replace(".", ",") : speed;
  const rate = formattedSpeed ? t(running ? "{0} ток/с" : "сред. {0} ток/с", formattedSpeed) : "—";
  const status = t(running ? "Агент работает" : "Агент свободен");
  return <span className="status-item status-tokens status-agent-tokens" data-running={running}
    title={[label, model, status, !running && speed && t("Средняя скорость последнего задания")].filter(Boolean).join(" · ")}>
    <span className="status-agent-icon" role="img" aria-label={status}>
      <Bot size={14} aria-hidden="true" />
      <i aria-hidden="true" />
    </span>
    <span className="status-agent-role">{label}</span>
    <span className="status-agent-rate">{rate}</span>
  </span>;
}

export function ChatAgentTab({ conversationId, sessionId, active, activity, indicator, toolLabel, responseText, renderItem }: {
  conversationId: string;
  sessionId: string;
  active: boolean;
  activity?: ChatAgentView;
  indicator: ReactNode;
  toolLabel: (tool: ToolActivity) => string;
  responseText: (message: JsonObject) => string;
  renderItem: (view: AgentTranscriptRenderState, ...args: Parameters<RenderItem>) => ReactNode;
}) {
  const [page, setPage] = useState<ChatHistoryPage>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [stopPending, setStopPending] = useState(false);
  const [atEnd, setAtEnd] = useState(true);
  const [position, setPosition] = useState(0);
  const [jump, setJump] = useState<{ key: string }>();
  const [overrides, setOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const requestId = useRef(0);
  const paging = useRef(false);
  const readingHistory = Boolean(page?.after);
  const followsAgentEnd = useCallback(() => active && follow.current && !readingHistory, [active, readingHistory]);
  const streaming = readingHistory ? null : activity?.liveMessage ?? null;
  const running = activity?.status === "running";
  const liveTools = readingHistory ? undefined : activity?.liveTools;
  const historyVersion = activity?.historyVersion;

  useEffect(() => {
    if (!active || readingHistory) return;
    let current = true;
    const observed = requestId.current;
    void window.piDesktop.getChatAgentHistory(conversationId, sessionId).then(latest => {
      if (!current || observed !== requestId.current || paging.current) return;
      setPage(previous => {
        if (!previous || !latest.rows.length) return previous ?? latest;
        const join = previous.rows.findIndex(row => row.id === latest.rows[0].id);
        if (join >= 0) return { ...latest, before: previous.before, rows: [...previous.rows.slice(0, join), ...latest.rows] };
        return follow.current || !previous.rows.length ? latest : previous;
      });
      setError("");
    }).catch(cause => { if (current && observed === requestId.current) setError(String(cause)); });
    return () => { current = false; };
  }, [active, conversationId, sessionId, historyVersion, readingHistory]);

  async function load(request?: ChatHistoryRequest) {
    if (paging.current && request && request.direction !== "at") return;
    const id = ++requestId.current;
    paging.current = true;
    setLoading(true);
    setError("");
    try {
      const next = await window.piDesktop.getChatAgentHistory(conversationId, sessionId, request);
      if (id !== requestId.current) return;
      if (!request || request.direction === "at") {
        follow.current = !request;
        setAtEnd(!request);
        setPage(next);
        setJump({ key: request ? `history:${request.id}:whole` : "end" });
      } else {
        const before = request.direction === "before";
        setPage(previous => {
          if (!previous || (before ? previous.before : previous.after) !== request.id) return previous;
          return { ...next, rows: before ? [...next.rows, ...previous.rows] : [...previous.rows, ...next.rows],
            before: before ? next.before : previous.before, after: before ? previous.after : next.after };
        });
      }
    } catch (cause) {
      if (id === requestId.current) setError(String(cause));
    } finally {
      if (id === requestId.current) { paging.current = false; setLoading(false); }
    }
  }

  const messages = useMemo(() => {
    const task = activity?.task;
    const saved = page?.rows.some(row => row.message?.role === "user" &&
      Number(row.message.timestamp) >= (activity?.startedAt ?? 0) && responseText(row.message) === task);
    return mergeTranscriptMessages(running && task && !saved
      ? [{ role: "user", timestamp: activity?.startedAt, content: task, optimistic: true }] : [], page, readingHistory);
  }, [page, readingHistory, running, activity?.task, activity?.startedAt, responseText]);
  const index = useMemo(() => indexTranscriptTools(messages), [messages]);
  const tools = useMemo(() => createTranscriptTools(index, liveTools ?? {}, streaming, messages.length, running && !readingHistory, t("Инструмент")),
    [index, liveTools, streaming, messages.length, running, readingHistory]);
  const rows = useMemo(() => buildTranscriptDisplay(tools.timeline(historyTimeline(messages, page, readingHistory)), index.inspections),
    [tools, messages, page, readingHistory, index.inspections]);
  const marks = useMemo(() => transcriptMarks(messages, page), [messages, page]);
  const citations = useMemo(() => indexWebCitations([
    ...Array.from(index.results.values(), message => ({ name: String(message.toolName ?? message.name ?? ""), result: resultMessagePayload(message) })),
    ...Object.values(liveTools ?? {}),
  ]), [index, liveTools]);
  const activeFold = currentTranscriptFold(rows, running, readingHistory);
  const turnStart = messages.reduce((last, message, index) => message.role === "user" ? index : last, -1);
  const showTimeline = Boolean(marks.length || page?.before || page?.after);
  const view = { id: sessionId, tools, inspections: index.inspections, streaming };
  const render: RenderItem = (...args) => renderItem(view, ...args);
  const renderRow = (display: TranscriptDisplayItem) => display.display === "single" ? render(display.item)
    : <TranscriptFold fold={describeTranscriptFold(display, tools, index.inspections,
      { working: running && !readingHistory, streaming, turnStart, activeFold },
      display.answer?.kind === "message" ? responseText(display.answer.message) : "")}
      renderItem={render} override={key => overrides.get(key)}
      onToggle={(key, expanded) => setOverrides(previous => new Map(previous).set(key, expanded))} />;

  useLayoutEffect(() => {
    const element = scroll.current;
    if (element && followsAgentEnd()) element.scrollTop = element.scrollHeight;
  }, [followsAgentEnd, rows, activity?.workingMessage, activity?.error]);

  async function stop() {
    setStopPending(true);
    try { await window.piDesktop.controlChatAgent(conversationId, { action: "stop", sessionId }); }
    catch (cause) { setError(String(cause)); }
    finally { setStopPending(false); }
  }

  const statusText = activity?.workingMessage?.replace(/^(?:Prefilling|Server prompt processing)\.\.\.\s*(?:[█░]+\s*)?/, `${t("Обработка запроса")} · `);
  const runningTool = Object.values(liveTools ?? {}).find(tool => tool.running);
  const showJump = !atEnd || readingHistory;
  return <section className={`conversation-body${showTimeline ? " has-timeline" : ""}`} role="tabpanel" id={`chat-panel-${sessionId}`}
    aria-labelledby={`chat-tab-${sessionId}`} inert={!active}>
      {showTimeline && <ChatTimeline marks={marks} position={position} atEnd={atEnd && !readingHistory}
        onEnd={() => void load()} onSelect={mark => {
          follow.current = false;
          if (page?.rows.some(row => row.id === mark.id)) setJump({ key: `history:${mark.id}:whole` });
          else void load({ direction: "at", id: mark.id });
        }} />}
      <div className="conversation-scroll" ref={scroll} tabIndex={0} onWheel={event => {
        if (event.deltaY >= 0) return;
        follow.current = false;
        if (event.currentTarget.scrollTop <= 360 && page?.before) void load({ direction: "before", id: page.before });
      }} onScroll={event => {
        if (!active) return;
        const element = event.currentTarget;
        const remaining = element.scrollHeight - element.scrollTop - element.clientHeight;
        follow.current = remaining <= 24 && !readingHistory;
        setAtEnd(follow.current);
        if (!follow.current && element.scrollTop <= 360 && page?.before) void load({ direction: "before", id: page.before });
        else if (page?.after && remaining <= 300) void load({ direction: "after", id: page.after });
      }}>
        <div className="thread">
          {page?.before && <button className="history-page-button" type="button" disabled={loading}
            onClick={() => void load({ direction: "before", id: page.before! })}>{t(loading ? "Загрузка истории…" : "Более ранние сообщения")}</button>}
          <WebCitations.Provider value={citations}>
            <VirtualFilm items={rows} itemKey={transcriptRowKey} renderItem={renderRow} resetKey={sessionId} scrollRef={scroll}
              jump={jump} startAtBottom={!readingHistory} followEnd={followsAgentEnd} onViewportItem={display => {
                const item = display.display === "single" ? display.item : display.process[0];
                setPosition(item.kind === "message" && typeof item.message.historyPosition === "number" ? item.message.historyPosition : item.sourceIndex);
              }} />
          </WebCitations.Provider>
          {page?.after && <button className="history-page-button" type="button" disabled={loading}
            onClick={() => void load({ direction: "after", id: page.after! })}>{t("Более поздние сообщения")}</button>}
          {!readingHistory && running && <div className="run-activity" role="status" aria-live="polite">
            <div className="run-activity-phase">{indicator}<span className="working-message">
              {runningTool ? toolLabel(runningTool) : statusText ?? t("Модель работает…")}</span>
              <button type="button" className="icon-button agent-stop" aria-label={t("Остановить агента")}
                title={t("Остановить агента")} disabled={stopPending} onClick={() => void stop()}><Square size={14} /></button>
            </div>
          </div>}
          {(error || activity?.error) && <div className="run-error" role="alert">{error || activity?.error}</div>}
          {!rows.length && !running && !error && !activity?.error && <div className="chat-loading" role="status">
            {!page && <span className="spinner" />}<span>{t(!page ? "Загрузка чата…" : "Агент ждёт задачи")}</span></div>}
        </div>
      </div>
    {showJump && <button type="button" className="scroll-to-bottom"
      title={t("К концу чата")} aria-label={t("Прокрутить чат до конца")} onClick={() => void load()}><ArrowDown size={17} /></button>}
  </section>;
}
