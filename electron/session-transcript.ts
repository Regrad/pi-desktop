import { sessionEntryToContextMessages, type SessionEntry } from "@earendil-works/pi-coding-agent";
import { chatMessageWindow, type ChatHistoryPage, type ChatHistoryRequest, type ChatHistoryRow } from "../shared/chat-history.js";
import { visibleGoalText } from "../shared/goal.js";
import { visibleImageAttachmentText } from "../shared/image-attachments.js";
import { visiblePlanRequestText } from "../shared/plan.js";

const visibleRoles = new Set(["user", "assistant", "toolResult", "tool", "bashExecution"]);
const pageBytes = 5 * 1024 * 1024;

export function transcriptEdits(branch: readonly SessionEntry[]) {
  return new Map(branch.filter(entry => entry.type === "context_edit").map(entry => [entry.targetId, entry]));
}

export function transcriptMessage(entry: SessionEntry, edit?: Extract<SessionEntry, { type: "context_edit" }>) {
  if ((entry.type !== "message" && entry.type !== "custom_message") || edit?.replacement === null) return;
  const [original] = sessionEntryToContextMessages(entry);
  if (!original) return;
  const message = { ...original };
  if (edit && "content" in message) {
    const content = edit.replacement.content;
    Object.assign(message, { content: typeof content === "string" && (message.role === "assistant" || message.role === "toolResult")
      ? [{ type: "text", text: content }] : content });
  }
  return message;
}

export function visibleTranscriptText(message: { role: string; content?: unknown }): string {
  const clean = (text: string) => message.role === "user"
    ? visiblePlanRequestText(visibleImageAttachmentText(visibleGoalText(text))) : text;
  const blocks = typeof message.content === "string" ? [message.content]
    : Array.isArray(message.content) ? message.content.flatMap(block => block?.type === "text" && typeof block.text === "string" ? [block.text] : []) : [];
  return blocks.map(clean).filter(text => text.trim()).join("\n\n");
}

/** Select visible rows from the active branch, including before any compaction. */
export function sessionTranscript(branch: SessionEntry[], request?: ChatHistoryRequest): ChatHistoryPage {
  const edits = transcriptEdits(branch);
  const rows: ChatHistoryRow[] = [];
  const turns: ChatHistoryPage["marks"] = [];
  let lastUser: ChatHistoryRow | undefined;
  for (const entry of branch) {
    const position = rows.length;
    if (entry.type === "compaction") {
      rows.push({ id: entry.id, position, entry: { type: entry.type, id: entry.id, timestamp: entry.timestamp, tokensBefore: entry.tokensBefore } });
      continue;
    }
    const message = transcriptMessage(entry, edits.get(entry.id));
    if (!message) continue;
    if (!visibleRoles.has(message.role) && !(message.role === "custom" && message.display !== false)) continue;
    const row = { id: entry.id, position, message };
    rows.push(row);
    if (message.role === "user") {
      lastUser = row;
      turns.push({ id: entry.id, position, timestamp: Date.parse(entry.timestamp) });
    }
  }
  if (lastUser) lastUser.editable = true;
  const count = Math.min(52, turns.length);
  const marks = Array.from({ length: count }, (_, index) => turns[Math.round(index * (turns.length - 1) / Math.max(1, count - 1))]);
  const target = request ? rows.findIndex(row => row.id === request.id) : rows.length;
  if (target === -1) throw new Error("Сообщение больше не в активной ветке чата.");
  const backward = !request || request.direction === "before";
  const boundary = request?.direction === "after" ? target + 1 : target;
  let first = boundary;
  let last = boundary;
  let bytes = 0;
  for (let index = backward ? boundary - 1 : boundary;
    index >= 0 && index < rows.length && last - first < chatMessageWindow; index += backward ? -1 : 1) {
    bytes += Buffer.byteLength(JSON.stringify(rows[index]));
    if (first !== last && bytes > pageBytes) break;
    if (backward) first = index;
    else last = index + 1;
  }
  const page = rows.slice(first, last);
  return { rows: page, before: first > 0 ? page[0]?.id : undefined, after: last < rows.length ? page.at(-1)?.id : undefined, marks, total: rows.length };
}
