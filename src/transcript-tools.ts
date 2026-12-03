import {
  groupToolProcess, isToolResult, messageKey, placeLiveTools, resultMessagePayload,
  toolResultIdentifier, transcriptPartKey, transcriptToolCalls,
  type ToolActivity, type TranscriptDisplayItem, type TranscriptProcessSection, type TranscriptTimelineItem,
} from "./chat-transcript.js";
import { createNestedToolLookup } from "./nested-tools.js";
import { answerCanPublishMedia, collectAnswerMedia } from "./comfy-images.js";
import { viewedImages } from "./viewed-images.js";

type JsonObject = Record<string, any>;
type Fold = Extract<TranscriptDisplayItem, { display: "fold" }>;
type WorkSection = Extract<TranscriptProcessSection, { kind: "work" }>;

export function indexTranscriptTools(messages: JsonObject[]) {
  const calls = new Set<string>();
  const results = new Map<string, JsonObject>();
  const inspections = new Map<string, ReturnType<typeof viewedImages>>();
  messages.forEach((message, sourceIndex) => {
    if (isToolResult(message)) {
      const id = toolResultIdentifier(message);
      if (id) results.set(id, message);
      const images = viewedImages(String(message.toolName ?? message.name ?? ""), message);
      if (images.length) inspections.set(id ?? messageKey(message, sourceIndex), images);
    } else {
      for (const { id } of transcriptToolCalls({ message, sourceIndex })) calls.add(id);
    }
  });
  return { calls, results, inspections };
}

export function createTranscriptTools(
  history: ReturnType<typeof indexTranscriptTools>, live: Readonly<Record<string, ToolActivity>>,
  streaming: JsonObject | null, tailIndex: number, working: boolean, defaultToolName: string,
) {
  const callIds = new Set(history.calls);
  if (streaming) for (const { id } of transcriptToolCalls({ message: streaming, sourceIndex: tailIndex })) callIds.add(id);
  const nested = createNestedToolLookup(live, history.results);
  const activeTools = Object.values(live);

  function callActivity(call: JsonObject, id: string): ToolActivity {
    const observed = live[id];
    const saved = history.results.get(id);
    return {
      id,
      name: String(call.name && call.name !== defaultToolName
        ? call.name : observed?.name ?? saved?.toolName ?? saved?.name ?? defaultToolName),
      args: call.arguments ?? call.args ?? observed?.args,
      partialArguments: typeof call.partialArguments === "string" ? call.partialArguments : undefined,
      result: saved ? resultMessagePayload(saved) : observed?.result,
      running: !saved && Boolean(observed?.running),
      preparing: !observed && !saved && working,
      error: saved ? Boolean(saved.isError) : observed?.error,
      startedAt: observed?.startedAt ?? 0,
    };
  }

  function resultActivity(message: JsonObject, sourceIndex: number): ToolActivity {
    const id = toolResultIdentifier(message) ?? messageKey(message, sourceIndex);
    return {
      id, name: String(message.toolName ?? message.name ?? live[id]?.name ?? defaultToolName),
      args: live[id]?.args, result: resultMessagePayload(message),
      running: false, error: Boolean(message.isError), startedAt: live[id]?.startedAt ?? 0,
    };
  }

  function timeline(historyRows: TranscriptTimelineItem[]): TranscriptTimelineItem[] {
    // Paired search results update the original call's card. They must not
    // create a second fold when an assistant reply came between call and result.
    let rows = historyRows.filter(item => {
      if (item.kind !== "message" || !isToolResult(item.message) ||
        (item.message.toolName ?? item.message.name) !== "web_search") return true;
      const id = toolResultIdentifier(item.message);
      return !id || !callIds.has(id) || history.inspections.has(id);
    });
    if (activeTools.length) {
      const known = new Set([...callIds, ...history.results.keys()]);
      for (const id of callIds) for (const tool of nested(id)) known.add(tool.id);
      rows = placeLiveTools(rows, activeTools, known, tailIndex);
    }
    return streaming ? [...rows, { kind: "message", message: streaming, sourceIndex: tailIndex,
      timestamp: Number.MAX_SAFE_INTEGER, order: Number.MAX_SAFE_INTEGER }] : rows;
  }

  return { callActivity, resultActivity, hasCall: (id: string) => callIds.has(id), nested, timeline };
}

type TranscriptTools = ReturnType<typeof createTranscriptTools>;

/** A tool call owns its card. A saved result is the fallback when the call is outside the history page. */
export function transcriptFoldTools(process: Fold["process"], tools: TranscriptTools) {
  const media: ToolActivity[] = [];
  const searches = new Map<string, ToolActivity>();
  const nestedSearches = new Map<string, ToolActivity[]>();
  for (const item of process) {
    if (item.kind !== "message") continue;
    if (isToolResult(item.message)) {
      const tool = tools.resultActivity(item.message, item.sourceIndex);
      media.push(tool);
      if (tool.name === "web_search" && !tools.hasCall(tool.id)) searches.set(tool.id, tool);
      continue;
    }
    for (const { call, id } of transcriptToolCalls(item)) {
      const tool = tools.callActivity(call, id);
      media.push(tool);
      if (tool.name === "web_search") searches.set(id, tool);
      const nested = tools.nested(id).filter(child => child.name === "web_search");
      if (nested.length) nestedSearches.set(id, nested);
      for (const child of nested) searches.set(child.id, child);
    }
  }
  return { media, searches, nestedSearches };
}

function describeWork(items: WorkSection["items"], tools: TranscriptTools, promoted: ReadonlyMap<string, ToolActivity>) {
  let calls = 0;
  let errors = 0;
  let thinking = false;
  for (const item of items) {
    if (item.kind !== "message") continue;
    if (isToolResult(item.message)) {
      const tool = tools.resultActivity(item.message, item.sourceIndex);
      if (!tools.hasCall(tool.id) && !promoted.has(tool.id)) {
        calls++;
        if (tool.error) errors++;
      }
      continue;
    }
    if (Array.isArray(item.message.content) && item.message.content.some((part: JsonObject) =>
      part?.type === "thinking" && String(part.thinking ?? part.text ?? "").trim())) thinking = true;
    for (const { call, id } of transcriptToolCalls(item)) {
      const candidates = [tools.callActivity(call, id), ...tools.nested(id)];
      for (const tool of candidates) {
        if (promoted.has(tool.id) || tool.name === "request_changes") continue;
        calls++;
        if (tool.error) errors++;
      }
    }
  }
  return { calls, errors, thinking };
}

type FoldSection = Exclude<TranscriptProcessSection, WorkSection> | (WorkSection & {
  key: string;
  active: boolean;
  calls: number;
  errors: number;
  thinking: boolean;
});

export function describeTranscriptFold(
  fold: Fold, tools: TranscriptTools, inspections: ReturnType<typeof indexTranscriptTools>["inspections"],
  run: { working: boolean; streaming: JsonObject | null; turnStart: number; activeFold?: string }, answerText: string,
) {
  const { media, searches, nestedSearches } = transcriptFoldTools(fold.process, tools);
  const { answer } = fold;
  const answerMessage = answer?.kind === "message" ? answer.message : undefined;
  const published = collectAnswerMedia(media, answerCanPublishMedia({
    streaming: answer?.kind === "message" && (answer.sourceMessage ?? answerMessage) === run.streaming,
    working: run.working,
    currentTurn: Boolean(answer && answer.sourceIndex >= run.turnStart),
    stopReason: answerMessage?.stopReason,
  }), answerText);
  const sections = groupToolProcess(fold.process, searches, nestedSearches, inspections);
  const hasCard = sections.some(section => section.kind !== "work");
  const visible = sections.flatMap((section, index): FoldSection[] => {
    if (section.kind !== "work") return [section];
    const { items } = section;
    const stats = describeWork(items, tools, searches);
    if (items.every(item => item.kind === "message" && isToolResult(item.message) &&
      tools.hasCall(toolResultIdentifier(item.message) ?? ""))) return [];
    if (hasCard && !stats.calls && !stats.thinking &&
        !items.some(item => item.kind !== "message" || item.message.role === "custom")) return [];
    const key = index === 0 ? fold.key : `work:${transcriptPartKey(items[0], 0)}`;
    const active = fold.key === run.activeFold && index === sections.length - 1 &&
      items.some(item => item.sourceIndex >= run.turnStart);
    return [{ ...section, ...stats, key, active }];
  });
  return { sections: visible, answer, published, searches };
}
