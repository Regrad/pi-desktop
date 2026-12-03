import type { ChatHistoryPage } from "../shared/chat-history.js";
import type { CompactionRecord, ConversationSnapshot } from "../shared/types.js";
import type { viewedImages } from "./viewed-images.js";

type JsonObject = Record<string, any>;

export interface ToolActivity {
  id: string;
  name: string;
  parentToolCallId?: string;
  args?: unknown;
  partialArguments?: string;
  result?: unknown;
  running: boolean;
  preparing?: boolean;
  error?: boolean;
  startedAt: number;
}

export type TranscriptTimelineItem =
  | {
      kind: "message";
      message: JsonObject;
      fragment?: "thinking" | "answer";
      fragmentIndex?: number;
      sourceMessage?: JsonObject;
      historyActions?: boolean;
      sourceIndex: number;
      timestamp: number;
      order: number;
    }
  | {
      kind: "live-tool";
      tool: ToolActivity;
      sourceIndex: number;
      timestamp: number;
      order: number;
    }
  | {
      kind: "browser";
      id: string;
      sourceIndex: number;
      timestamp: number;
      order: number;
    }
  | {
      kind: "extension";
      entry: ConversationSnapshot["entries"][number];
      sourceIndex: number;
      timestamp: number;
      order: number;
    }
  | {
      kind: "compaction";
      entry: ConversationSnapshot["entries"][number];
      record?: CompactionRecord;
      sourceIndex: number;
      timestamp: number;
      order: number;
    };

/**
 * Each visible assistant text ends the preceding process group. Later
 * thinking and tools start a new group below it.
 * Content fragments retain their original order, including while streaming.
 */
export type TranscriptDisplayItem =
  | { display: "single"; item: TranscriptTimelineItem }
  | {
      display: "fold";
      key: string;
      process: TranscriptTimelineItem[];
      answer?: TranscriptTimelineItem;
    };

export type TranscriptProcessSection =
  | { kind: "work"; items: TranscriptTimelineItem[] }
  | Extract<TranscriptTimelineItem, { kind: "browser" }>
  | { kind: "search"; calls: ToolActivity[] }
  | { kind: "images"; id: string; images: ReturnType<typeof viewedImages> };

export function messageKey(message: JsonObject, index: number): string {
  if (typeof message.historyEntryId === "string") return `history:${message.historyEntryId}`;
  // Several tool results can share a timestamp. Position in this session is
  // part of the identity, not just a fallback for messages without a timestamp.
  return `message:${index}:${String(message.id ?? message.timestamp ?? message.role)}`;
}

function historyMessageIdentity(message: JsonObject): string {
  return JSON.stringify([message.role, transcriptTimestamp(message.timestamp, 0), message.toolCallId ?? message.tool_call_id ?? ""]);
}

export function transcriptTimestamp(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

export function toolCallParts(message: JsonObject): JsonObject[] {
  if (!Array.isArray(message.content)) return [];
  return message.content.filter(
    (part: JsonObject) =>
      part?.type === "toolCall" || part?.type === "tool_call",
  );
}

export function toolCallIdentifier(call: JsonObject, fallback: string): string {
  return String(call.id ?? call.toolCallId ?? call.tool_call_id ?? fallback);
}

export function toolResultIdentifier(message: JsonObject): string | undefined {
  const id = message.toolCallId ?? message.tool_call_id ?? message.id;
  return id === undefined ? undefined : String(id);
}

export function isToolResult(message: JsonObject): boolean {
  return message.role === "toolResult" || message.role === "tool";
}

/** Use the original message's call order even when visible text splits it into several rows. */
export function transcriptToolCalls(item: { message: JsonObject; sourceIndex: number; sourceMessage?: JsonObject }) {
  const calls = toolCallParts(item.message);
  const original = item.sourceMessage ? toolCallParts(item.sourceMessage) : calls;
  const key = messageKey(item.sourceMessage ?? item.message, item.sourceIndex);
  return calls.map((call, index) => {
    const position = original.indexOf(call);
    return { call, id: toolCallIdentifier(call, `${key}-${position >= 0 ? position : index}`) };
  });
}

export function messageWithoutToolCalls(message: JsonObject): JsonObject | undefined {
  if (!Array.isArray(message.content)) return message;
  const content = message.content.filter(
    (part: JsonObject) =>
      part?.type !== "toolCall" && part?.type !== "tool_call",
  );
  return content.length ? { ...message, content } : undefined;
}

export function hasAnswerText(message: JsonObject): boolean {
  if (typeof message.content === "string") return Boolean(message.content.trim());
  if (!Array.isArray(message.content)) return false;
  return message.content.some(
    (part: JsonObject) =>
      part?.type === "text" && String(part.text ?? "").trim(),
  );
}

export function placeLiveTools(
  items: TranscriptTimelineItem[], tools: ToolActivity[], backedIds: ReadonlySet<string>, sourceIndex: number,
): TranscriptTimelineItem[] {
  const pending = tools.filter(tool => tool.name !== "request_changes" && !backedIds.has(tool.id));
  if (!pending.length) return items;
  return [...items, ...pending.map((tool, index): TranscriptTimelineItem => ({
    kind: "live-tool", tool, sourceIndex, timestamp: tool.startedAt, order: Number.MAX_SAFE_INTEGER - pending.length + index,
  }))].sort((left, right) => left.timestamp - right.timestamp || left.order - right.order);
}

function transcriptFoldKey(items: TranscriptTimelineItem[]): string {
  // A result can arrive just before a streaming message. In a fold with an
  // assistant message, use that message so the late result cannot replace it.
  const first = items.find(item => item.kind === "message" && item.message.role === "assistant")
    ?? items.find(item => item.kind === "message") ?? items[0];
  return `fold:${transcriptPartKey(first, 0)}`;
}

export function splitAssistantTimelineItem(item: TranscriptTimelineItem): TranscriptTimelineItem[] {
  if (item.kind !== "message" || item.message.role !== "assistant") return [item];
  const content: JsonObject[] = Array.isArray(item.message.content)
    ? item.message.content
    : [];
  const groups: { process: boolean; index: number; content: JsonObject[] }[] = [];
  content.forEach((part, index) => {
    if (["toolCall", "tool_call"].includes(String(part?.type)) && part.name === "request_changes") return;
    const process = ["thinking", "toolCall", "tool_call"].includes(String(part?.type));
    const previous = groups[groups.length - 1];
    if (previous?.process === process) previous.content.push(part);
    else groups.push({ process, index, content: [part] });
  });
  if (!groups.length) return content.length ? [] : [item];
  if (groups.length < 2) return groups[0].content.length === content.length ? [item] : [{
    ...item, sourceMessage: item.sourceMessage ?? item.message,
    message: { ...item.message, content: groups[0].content },
  }];
  const lastAnswer = groups.reduce((last, group, index) => !group.process &&
    hasAnswerText({ content: group.content }) ? index : last, -1);
  return groups.map((group, index) => ({
    ...item,
    fragment: group.process ? "thinking" : "answer",
    fragmentIndex: group.index,
    sourceMessage: item.message,
    historyActions: index === lastAnswer,
    message: { ...item.message, content: group.content },
  }));
}

export function buildTranscriptDisplay(
  items: TranscriptTimelineItem[],
  inspected: ReadonlyMap<string, ReturnType<typeof viewedImages>> = new Map(),
  browserAnchors: ReadonlyMap<string, string[]> = new Map(),
): TranscriptDisplayItem[] {
  const result: TranscriptDisplayItem[] = [];
  const placedPreviews = new Set<string>();
  let buffer: TranscriptTimelineItem[] = [];
  // Give streaming work its own row before a search result or answer arrives.
  const hasGroupedWork = () => buffer.some((item) => item.kind === "browser" || item.kind === "message" && (
    (item.message.role === "assistant" && Array.isArray(item.message.content) &&
      (item.message.content.some((part: JsonObject) => part?.type === "thinking") || toolCallParts(item.message).length > 0)) ||
    item.message.toolName === "web_search" ||
    (["toolResult", "tool"].includes(item.message.role) &&
      inspected.has(toolResultIdentifier(item.message) ?? messageKey(item.message, item.sourceIndex)))
  ));
  const flush = () => {
    if (hasGroupedWork()) result.push({ display: "fold", key: transcriptFoldKey(buffer), process: buffer });
    else for (const item of buffer) result.push({ display: "single", item });
    buffer = [];
  };
  const placePreviews = (item: TranscriptTimelineItem, toolIds: string[]) => {
    for (const toolId of toolIds) for (const id of browserAnchors.get(toolId) ?? []) {
      if (placedPreviews.has(id)) continue;
      placedPreviews.add(id);
      // Finished thumbnails are visible sections inside the existing work row.
      buffer.push({ kind: "browser", id, sourceIndex: item.sourceIndex, timestamp: item.timestamp, order: item.order });
    }
  };
  for (const item of items.flatMap(splitAssistantTimelineItem)) {
    if (item.kind === "compaction" || item.kind === "live-tool") {
      flush();
      result.push({ display: "single", item });
      if (item.kind === "live-tool") placePreviews(item, [item.tool.id]);
      continue;
    }
    if (item.kind === "extension" || item.kind === "browser") {
      buffer.push(item);
      continue;
    }
    const role = String(item.message.role ?? "");
    if (role === "custom" && item.message.display === false) continue;
    if (role !== "assistant") {
      if (isToolResult(item.message)) {
        if ((item.message.toolName ?? item.message.name) === "request_changes") continue;
        buffer.push(item);
        const toolId = toolResultIdentifier(item.message);
        if (toolId) placePreviews(item, [toolId]);
        continue;
      }
      flush();
      result.push({ display: "single", item });
      continue;
    }
    if (!hasAnswerText(item.message)) {
      buffer.push(item);
      if (browserAnchors.size) placePreviews(item, transcriptToolCalls(item).map(({ id }) => id));
      continue;
    }
    if (buffer.length) {
      result.push({
        display: "fold",
        key: transcriptFoldKey(buffer),
        process: buffer.slice(),
        answer: item,
      });
    } else {
      result.push({ display: "single", item });
    }
    buffer = [];
  }
  flush();
  return result;
}

export function groupToolProcess(
  items: TranscriptTimelineItem[],
  webTools: ReadonlyMap<string, ToolActivity>,
  nestedSearches: ReadonlyMap<string, ToolActivity[]>,
  inspected: ReadonlyMap<string, ReturnType<typeof viewedImages>> = new Map(),
): TranscriptProcessSection[] {
  const sections: TranscriptProcessSection[] = [];
  const placed = new Set<string>();
  const addWork = (item: TranscriptTimelineItem) => {
    const last = sections.at(-1);
    if (last?.kind === "work") last.items.push(item);
    else sections.push({ kind: "work", items: [item] });
  };
  const addSearch = (tool: ToolActivity) => {
    if (placed.has(tool.id)) return;
    placed.add(tool.id);
    const last = sections.at(-1);
    if (last?.kind === "search") last.calls.push(tool);
    else sections.push({ kind: "search", calls: [tool] });
  };
  for (const item of items) {
    if (item.kind === "browser") {
      sections.push(item);
      continue;
    }
    if (item.kind !== "message") {
      addWork(item);
      continue;
    }
    const { message, sourceIndex } = item;
    const key = messageKey(message, sourceIndex);
    if (isToolResult(message)) {
      const id = toolResultIdentifier(message) ?? key;
      const tool = webTools.get(id);
      const images = inspected.get(id);
      if (tool) addSearch(tool);
      else if (images) {
        if (placed.has(id)) continue;
        placed.add(id);
        const last = sections.at(-1);
        if (last?.kind === "images") last.images.push(...images);
        else sections.push({ kind: "images", id, images: [...images] });
      }
      else addWork(item);
      continue;
    }
    const calls = transcriptToolCalls(item);
    if (!calls.some(({ id }) => webTools.has(id) || nestedSearches.has(id))) {
      addWork(item);
      continue;
    }
    let work: JsonObject[] = [];
    let start = 0;
    let callIndex = 0;
    const flush = () => {
      if (!work.length) return;
      addWork({ ...item, sourceMessage: item.sourceMessage ?? message,
        fragmentIndex: (item.fragmentIndex ?? 0) + start, message: { ...message, content: work } });
      work = [];
    };
    const push = (part: JsonObject, index: number) => {
      if (!work.length) start = index;
      work.push(part);
    };
    (message.content as JsonObject[]).forEach((part, index) => {
      if (part?.type !== "toolCall" && part?.type !== "tool_call") {
        push(part, index);
        return;
      }
      const { id } = calls[callIndex++];
      const direct = webTools.get(id);
      const nested = nestedSearches.get(id);
      if (!direct) push({ ...part, id }, index);
      if (!direct && !nested) return;
      flush();
      if (direct) addSearch(direct);
      nested?.forEach(addSearch);
    });
    flush();
  }
  return sections;
}

export function resultMessagePayload(message: JsonObject): JsonObject {
  return {
    content: Array.isArray(message.content)
      ? message.content
      : typeof message.content === "string"
        ? [{ type: "text", text: message.content }]
        : [],
    details: message.details,
    isError: Boolean(message.isError),
  };
}

export function transcriptItemKey(
  item: TranscriptTimelineItem,
  index: number,
): string {
  if (item.kind === "message")
    return `${messageKey(item.message, item.sourceIndex)}:${item.fragment ?? "whole"}${item.fragmentIndex === undefined ? "" : `:${item.fragmentIndex}`}`;
  if (item.kind === "live-tool") return `live-tool:${item.tool.id}`;
  if (item.kind === "browser") return `browser:${item.id}`;
  return String(item.entry.id ?? `${item.kind}-${item.sourceIndex}-${index}`);
}

/** Within a fold, part zero retains its key when an answer creates a second fragment. */
export function transcriptPartKey(item: TranscriptTimelineItem, index: number): string {
  return item.kind === "message" ? `${messageKey(item.message, item.sourceIndex)}:${item.fragmentIndex ?? 0}`
    : transcriptItemKey(item, index);
}

export function transcriptRowKey(row: TranscriptDisplayItem): string {
  if (row.display === "single") return transcriptItemKey(row.item, 0);
  return row.key;
}

export function currentTranscriptFold(rows: TranscriptDisplayItem[], working: boolean, readingHistory: boolean) {
  if (!working || readingHistory) return undefined;
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index];
    // A native call can report progress before its transcript entry arrives.
    if (row.display === "single" && row.item.kind === "live-tool") continue;
    return row.display === "fold" && !row.answer ? row.key : undefined;
  }
  return undefined;
}

type BrowserAnchor = { id: string; anchorToolCallId: string };

export function transcriptBrowserAnchors(completed: Iterable<BrowserAnchor>) {
  const anchors = new Map<string, string[]>();
  for (const { id, anchorToolCallId } of completed) {
    const ids = anchors.get(anchorToolCallId);
    if (ids) ids.push(id);
    else anchors.set(anchorToolCallId, [id]);
  }
  return anchors;
}

export function filmScrollOffset(film: HTMLElement, scroll: HTMLElement): number {
  return film.getBoundingClientRect().top - scroll.getBoundingClientRect().top
    + scroll.scrollTop - scroll.clientTop;
}

export function mergeTranscriptMessages(messages: JsonObject[], historyPage: ChatHistoryPage | undefined, readingHistory: boolean) {
  if (!historyPage) return messages;
  const stored = historyPage.rows.flatMap<JsonObject>(row => row.message ? [{ ...row.message, historyEntryId: row.id, historyPosition: row.position, historyEditable: row.editable }] : []);
  if (readingHistory) return stored;
  const boundary = stored.reduce((latest, message) => Math.max(latest, transcriptTimestamp(message.timestamp, 0)), 0);
  const savedCounts = new Map<string, number>();
  for (const message of stored) {
    const key = historyMessageIdentity(message);
    savedCounts.set(key, (savedCounts.get(key) ?? 0) + 1);
  }
  const tail = messages.filter(message => {
    if (["system", "compactionSummary", "branchSummary"].includes(message.role) ||
      transcriptTimestamp(message.timestamp, Number.MAX_SAFE_INTEGER) < boundary) return false;
    const key = historyMessageIdentity(message);
    const saved = savedCounts.get(key) ?? 0;
    if (!saved) return true;
    savedCounts.set(key, saved - 1);
    return false;
  });
  return [...stored, ...tail];
}

export function historyTimeline(
  displayMessages: JsonObject[], historyPage: ChatHistoryPage | undefined, readingHistory: boolean,
  entries: ConversationSnapshot["entries"] = [], compactions: CompactionRecord[] = [],
): TranscriptTimelineItem[] {
  const storedEntries = historyPage?.rows.flatMap(row => row.entry ? [{ ...row.entry, historyPosition: row.position }] : []) ?? [];
  const known = new Set(storedEntries.map(entry => entry.id));
  const visibleEntries = [
    ...storedEntries,
    ...(readingHistory ? [] : entries.filter(entry => !known.has(entry.id) &&
      (!historyPage || transcriptTimestamp(entry.timestamp, 0) > transcriptTimestamp(historyPage.rows.at(-1)?.entry?.timestamp ?? historyPage.rows.at(-1)?.message?.timestamp, 0)))),
  ];
  const visibleExtensionEntries = visibleEntries.filter(
    (entry) => entry.renderedLines?.length,
  );
  const compactionByEntry = new Map(compactions.map(record => [record.entryId, record]));
  const compactionEntries = visibleEntries.filter(
    (entry) => entry.type === "compaction",
  );
  return [
    ...displayMessages.map(
      (message, sourceIndex): TranscriptTimelineItem => ({
        kind: "message",
        message,
        sourceIndex,
        timestamp: transcriptTimestamp(
          message.timestamp,
          Number.MAX_SAFE_INTEGER - 100_000 + sourceIndex,
        ),
        order: sourceIndex * 2,
      }),
    ),
    ...visibleExtensionEntries.map(
      (entry, sourceIndex): TranscriptTimelineItem => ({
        kind: "extension",
        entry,
        sourceIndex,
        timestamp: transcriptTimestamp(
          entry.timestamp,
          Number.MAX_SAFE_INTEGER - 50_000 + sourceIndex,
        ),
        order: sourceIndex * 2 + 1,
      }),
    ),
    ...compactionEntries.map(
      (entry, sourceIndex): TranscriptTimelineItem => ({
        kind: "compaction",
        entry,
        record: entry.id ? compactionByEntry.get(entry.id) : undefined,
        sourceIndex,
        timestamp: transcriptTimestamp(
          entry.timestamp,
          Number.MAX_SAFE_INTEGER - 25_000 + sourceIndex,
        ),
        order: sourceIndex * 2 + 2,
      }),
    ),
  ].sort(
    (left, right) =>
      left.timestamp - right.timestamp || left.order - right.order,
  );
}

export function transcriptMarks(displayMessages: JsonObject[], historyPage?: ChatHistoryPage) {
  const persisted = historyPage?.marks ?? [];
  const live = displayMessages.flatMap((message, index) => message.role === "user" && !message.historyEntryId ? [{
    id: messageKey(message, index), position: (historyPage?.total ?? 0) + index,
    timestamp: transcriptTimestamp(message.timestamp, 0),
  }] : []);
  const marks = [...persisted, ...live];
  return marks.length <= 52 ? marks : Array.from({ length: 52 }, (_, index) => marks[Math.round(index * (marks.length - 1) / 51)]);
}
