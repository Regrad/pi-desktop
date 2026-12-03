import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildTranscriptDisplay as build, groupToolProcess as webProcess, splitAssistantTimelineItem as split,
  hasAnswerText as hasAnswer, messageKey, transcriptItemKey, placeLiveTools, filmScrollOffset as offset, historyTimeline,
  mergeTranscriptMessages, transcriptToolCalls, currentTranscriptFold,
} from "../src/chat-transcript.ts";

const source = readFileSync(new URL("../src/VirtualFilm.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
const item = (sourceIndex, role, content, timestamp = 100) => ({
  kind: "message", sourceIndex, message: { role, timestamp, content },
});
const key = entry => `${messageKey(entry.message, entry.sourceIndex)}:${entry.fragment ?? "whole"}:${entry.fragmentIndex ?? "whole"}`;

test("a finished live tool without a history row stays before the next answer", () => {
  const user = { ...item(0, "user", "Check the files"), timestamp: 100, order: 0 };
  const answer = { ...item(1, "assistant", "Checked them"), timestamp: 300, order: 2 };
  const tool = { id: "read-1", name: "read", startedAt: 200, running: false };
  const rows = build(placeLiveTools([user, answer], [tool], new Set(), 2));
  assert.deepEqual(rows.map(row => row.item?.kind), ["message", "live-tool", "message"]);
  assert.equal(rows[1].item.tool.id, tool.id);
  assert.equal(rows[2].item.message, answer.message);
  const saved = { ...item(2, "toolResult", "Done", 250), timestamp: 250, order: 4 };
  assert.deepEqual(placeLiveTools([user, saved, answer], [tool], new Set([tool.id]), 3), [user, saved, answer]);
});

test("a live sidebar preview leaves work together and its thumbnail appears at the original call", () => {
  const first = item(0, "assistant", [{ type: "toolCall", name: "browser", id: "browser-1" }]);
  const result = item(1, "toolResult", []);
  result.message.toolCallId = "browser-1";
  const later = item(2, "assistant", [{ type: "thinking", thinking: "A different part of the task" }]);
  const aside = item(3, "assistant", "Now check another page");
  const parent = item(4, "assistant", [{ type: "toolCall", name: "codemode", id: "parent-2" }]);
  const answer = item(5, "assistant", "Done");
  const anchors = new Map([["browser-1", ["preview-1"]], ["parent-2", ["preview-2"]]]);
  const live = build([first, result, later]);
  assert.equal(live.length, 1);
  assert.deepEqual(live[0].process, [first, result, later]);
  const settled = build([first, result, later], new Map(), anchors);
  assert.equal(settled.length, 1);
  assert.equal(settled[0].key, live[0].key, "the thumbnail does not replace the work row");
  const sections = webProcess(settled[0].process, new Map(), new Map());
  assert.deepEqual(sections.map(section => section.kind), ["work", "browser", "work"]);
  assert.equal(sections[1].id, "preview-1");
  assert.equal(sections[2].items.at(-1), later);
  const complete = build([first, result, later, aside, parent, answer], new Map(), anchors);
  assert.deepEqual(complete.map(row => row.display), ["fold", "fold"]);
  assert.deepEqual(complete.map(row => row.process.filter(item => item.kind === "browser").map(item => item.id)),
    [["preview-1"], ["preview-2"]]);
  assert.equal(complete[0].answer, aside);
  assert.equal(complete[1].answer, answer);
});

test("approval calls stay in history data while only their visible proposal reaches the transcript", () => {
  const call = { type: "toolCall", name: "request_changes", id: "approve", arguments: {} };
  const proposal = { type: "text", text: "I will update the sprite palette." };
  const assistant = item(0, "assistant", [proposal, call]);
  const result = { ...item(1, "toolResult", [{ type: "text", text: "Internal approval state" }]), message: {
    role: "toolResult", toolName: "request_changes", toolCallId: "approve", content: [] } };
  const rows = build([assistant, result]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].display, "single", "no empty tool fold is left behind");
  assert.deepEqual(rows[0].item.message.content, [proposal]);
  assert.equal(rows[0].item.sourceMessage, assistant.message);
  assert.deepEqual(assistant.message.content, [proposal, call], "the session message is unchanged");
  assert.deepEqual(build([item(2, "assistant", [call]), result]), []);
});

test("hiding approval calls preserves neighbouring tools, thoughts and fragment identities", () => {
  const thinking = { type: "thinking", thinking: "Choose a palette" };
  const approval = { type: "tool_call", name: "request_changes", id: "approve" };
  const read = { type: "toolCall", name: "read", id: "read" };
  const text = { type: "text", text: "Proposal" };
  const source = item(0, "assistant", [thinking, approval, read, text]);
  const fragments = split(source);
  assert.deepEqual(fragments.map(value => value.message.content), [[thinking, read], [text]]);
  assert.deepEqual(fragments.map(value => value.fragmentIndex), [0, 3]);
  assert.ok(fragments.every(value => value.sourceMessage === source.message));
});

test("web research keeps one stable row when further calls and the answer arrive", () => {
  const first = item(0, "assistant", [{ type: "toolCall", name: "web_search", id: "first", arguments: {} }]);
  const other = item(1, "assistant", [{ type: "toolCall", name: "web_search", id: "second", arguments: {} }]);
  const answer = item(2, "assistant", "Answer with citations");
  const [live] = build([first]);
  const completed = build([first, other, answer]);
  assert.equal(live.display, "fold");
  assert.equal(live.answer, undefined);
  assert.equal(completed.length, 1);
  assert.equal(completed[0].key, live.key);
  assert.deepEqual(completed[0].process, [first, other]);
  assert.equal(completed[0].answer, answer);
});

test("web search appears between earlier thoughts and the reasoning that follows it", () => {
  const before = { type: "thinking", thinking: "Preparing a search" };
  const search = { type: "toolCall", name: "web_search", id: "search-1" };
  const after = { type: "thinking", thinking: "Evaluating citations" };
  const call = { id: search.id, name: "web_search" };
  const calls = new Map([[call.id, call]]);
  const message = item(0, "assistant", [before, search, after]);
  const sections = webProcess([message], calls, new Map());
  assert.deepEqual(sections.map(section => section.kind), ["work", "search", "work"]);
  assert.deepEqual(sections[0].items[0].message.content, [before]);
  assert.deepEqual(sections[1].calls, [call]);
  assert.deepEqual(sections[2].items[0].message.content, [after]);
  assert.equal(sections[2].items[0].sourceMessage, message.message);

  const first = item(0, "assistant", [before, search]);
  const result = item(1, "toolResult", []);
  result.message.toolCallId = call.id;
  const next = item(2, "assistant", [after]);
  const [fold] = build([first, result, next]);
  const continued = webProcess(fold.process, calls, new Map());
  assert.deepEqual(continued.map(section => section.kind), ["work", "search", "work"]);
  assert.deepEqual(continued[1].calls, [call]);
  assert.equal(continued[2].items[0], next);
});

test("adjacent direct and nested web calls share a section until later reasoning", () => {
  const a = { id: "web-1", name: "web_search" };
  const b = { id: "web-2", name: "web_search" };
  const c = { id: "web-3", name: "web_search" };
  const parent = item(0, "assistant", [{ type: "toolCall", name: "codemode", id: "parent" }]);
  const direct = item(1, "assistant", [{ type: "toolCall", ...b }]);
  const reasoning = item(2, "assistant", [{ type: "thinking", thinking: "Check a missing fact" }]);
  const last = item(3, "assistant", [{ type: "toolCall", ...c }]);
  const result = webProcess([parent, direct, reasoning, last], new Map([a, b, c].map(tool => [tool.id, tool])),
    new Map([["parent", [a]]]));
  assert.deepEqual(result.map(section => section.kind), ["work", "search", "work", "search"]);
  assert.deepEqual(result[1].calls, [a, b]);
  assert.deepEqual(result[3].calls, [c]);
  assert.equal(result[2].items[0], reasoning);
});

test("viewed images appear at their results, grouping adjacent results until the next activity", () => {
  const command = item(0, "assistant", [{ type: "toolCall", name: "read", id: "first" }]);
  const result = (index, id) => ({ ...item(index, "toolResult", []), message: { role: "toolResult", toolCallId: id } });
  const first = result(1, "first");
  const second = result(2, "second");
  const thinking = item(3, "assistant", [{ type: "thinking", thinking: "Compare the first views" }]);
  const third = result(4, "third");
  const images = new Map([["first", ["front"]], ["second", ["side"]], ["third", ["detail"]]]);
  const items = [command, first, second, second, thinking, third];
  const [live] = build(items, images);
  const [complete] = build([...items, item(5, "assistant", "All checked")], images);
  assert.equal(live.key, complete.key);
  assert.deepEqual(webProcess(live.process, new Map(), new Map(), images), [
    { kind: "work", items: [command] },
    { kind: "images", id: "first", images: ["front", "side"] },
    { kind: "work", items: [thinking] },
    { kind: "images", id: "third", images: ["detail"] },
  ]);
});

test("tool-use commentary remains visible when the next assistant reply arrives", () => {
  const first = item(0, "assistant", [
    { type: "thinking", thinking: "Inspecting the project" },
    { type: "text", text: "Сначала проверю файлы." },
    { type: "toolCall", id: "read-1", name: "read", arguments: {} },
  ]);
  first.message.stopReason = "toolUse";
  const tool = item(1, "toolResult", [{ type: "text", text: "File contents" }]);
  const final = item(2, "assistant", [
    { type: "thinking", thinking: "Checking the result" },
    { type: "text", text: "Проверка завершена." },
  ]);
  const visible = build([first, tool, final]).flatMap(row => {
    const entry = row.display === "fold" ? row.answer : row.item;
    return entry.kind === "message" && entry.message.role === "assistant"
      ? entry.message.content.filter(part => part.type === "text").map(part => part.text) : [];
  });
  assert.deepEqual(visible, ["Сначала проверю файлы.", "Проверка завершена."]);
});

test("timestamps and even repeated external IDs are not React row identities", () => {
  const a = { role: "toolResult", timestamp: 100, id: "same" };
  assert.notEqual(messageKey(a, 0), messageKey(a, 1));
  assert.equal(messageKey(a, 0), messageKey({ ...a, content: "updated" }, 0));
});

test("each direct reply closes its own fold and all fragments have distinct identities", () => {
  const first = item(0, "assistant", [{ type: "thinking", thinking: "Reasoning" }, { type: "text", text: "First answer" }]);
  first.message.stopReason = "toolUse";
  const second = item(1, "assistant", [{ type: "thinking", thinking: "More reasoning" }, { type: "text", text: "Second answer" }]);
  const result = build([first, second]);
  assert.equal(result.length, 2);
  assert.ok(result.every(row => row.display === "fold"));
  const keys = result.flatMap(fold => [...fold.process, fold.answer]).map(key);
  assert.equal(new Set(keys).size, keys.length);
  assert.notEqual(result[0].key, result[1].key);
});

test("completed answer stays visible across checklist continuation and later tool commentary", () => {
  const first = item(0, "assistant", [{ type: "thinking", thinking: "Task one reasoning" }, { type: "text", text: "Task one completed" }]);
  first.message.stopReason = "stop";
  const service = item(1, "custom", [{ type: "text", text: "Continue checklist" }]);
  service.message.display = false;
  const next = item(2, "assistant", [{ type: "text", text: "Starting task two" }, { type: "toolCall", id: "next-tool", name: "read", arguments: {} }]);
  next.message.stopReason = "toolUse";
  const nextThinking = item(3, "assistant", [{ type: "thinking", thinking: "Task two reasoning" }]);
  const final = item(4, "assistant", [{ type: "text", text: "Task two completed" }]);
  final.message.stopReason = "stop";
  for (const tail of [[next], [next, nextThinking], [next, nextThinking, final]]) {
    const rows = build([first, service, ...tail]);
    assert.equal(rows[0].display, "fold");
    assert.equal(rows[0].answer.sourceIndex, first.sourceIndex);
    assert.ok(!rows.some(row => row.display === "fold" && row.process.some(entry => entry.sourceIndex === first.sourceIndex && entry.fragment !== "thinking")));
  }
});

test("consecutive final answers, including legacy messages without stopReason, stay visible", () => {
  const first = item(0, "assistant", [{ type: "thinking", thinking: "First reasoning" }, { type: "text", text: "First result" }]);
  const second = item(1, "assistant", [{ type: "thinking", thinking: "Second reasoning" }, { type: "text", text: "Second result" }]);
  const rows = build([first, second]);
  assert.deepEqual(rows.map(row => row.answer.sourceIndex), [0, 1]);
});

test("live reply after a completed answer cannot replace the completed answer", () => {
  const first = item(0, "assistant", [{ type: "thinking", thinking: "Reasoning" }, { type: "text", text: "Completed result" }]);
  first.message.stopReason = "stop";
  const live = item(1, "assistant", [{ type: "text", text: "New reply still streaming" }]);
  const rows = build([first, live], live.message);
  assert.equal(rows[0].answer.sourceIndex, first.sourceIndex);
  assert.equal(rows[1].item.message, live.message);
});

test("legacy tool-call commentary remains visible even without stopReason", () => {
  const first = item(0, "assistant", [{ type: "thinking", thinking: "Reasoning" }, { type: "text", text: "Reading" }, { type: "tool_call", id: "read" }]);
  const final = item(1, "assistant", [{ type: "text", text: "Completed result" }]);
  final.message.stopReason = "stop";
  const rows = build([first, final]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].answer.sourceIndex, first.sourceIndex);
  assert.equal(rows[1].answer.sourceIndex, final.sourceIndex);
  assert.ok(rows.every(row => row.process.every(entry => !hasAnswer(entry.message))));
});

test("simultaneous tool results remain distinct before and after folding", () => {
  const reasoning = item(0, "assistant", [{ type: "thinking", thinking: "Working" }]);
  const results = [item(1, "toolResult", []), item(2, "toolResult", [])];
  const before = build([reasoning, ...results]);
  const keys = before[0].process.map(key);
  assert.equal(new Set(keys).size, keys.length);
  const answer = item(3, "assistant", [{ type: "text", text: "Done" }]);
  const folded = build([reasoning, ...results, answer]);
  assert.equal(folded.length, 1);
  assert.equal(folded[0].key, before[0].key);
  assert.equal(folded[0].process.length, 3);
});

test("live thoughts collapse as text arrives and fragments retain their streaming source", () => {
  const entry = item(0, "assistant", [{ type: "thinking", thinking: "Reasoning" }, { type: "text", text: "Answer" }]);
  const [initial] = build([item(0, "assistant", entry.message.content.slice(0, 1))]);
  const fragments = split(entry);
  assert.equal(fragments.length, 2);
  assert.notEqual(key(fragments[0]), key(fragments[1]));
  assert.ok(fragments.every(fragment => fragment.sourceMessage === entry.message));
  const rows = build([entry]);
  assert.equal(rows[0].display, "fold");
  assert.equal(rows[0].key, initial.key, "the first text delta does not replace the reasoning row");
  assert.equal(rows[0].process[0].fragment, "thinking");
  assert.equal(rows[0].answer.fragment, "answer");
});

test("alternating thoughts, text and tools within one message preserve their exact order", () => {
  const content = [
    { type: "thinking", thinking: "First thoughts" },
    { type: "text", text: "Первая реплика" },
    { type: "toolCall", id: "one", name: "read", arguments: {} },
    { type: "thinking", thinking: "Second thoughts" },
    { type: "text", text: "Вторая реплика" },
    { type: "thinking", thinking: "Still working" },
  ];
  const message = item(0, "assistant", content);
  const original = structuredClone(message);
  const rows = build([message]);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map(row => row.display), ["fold", "fold", "fold"]);
  assert.deepEqual(rows[0].process[0].message.content, content.slice(0, 1));
  assert.deepEqual(rows[0].answer.message.content, content.slice(1, 2));
  assert.deepEqual(rows[1].process[0].message.content, content.slice(2, 4));
  assert.deepEqual(rows[1].answer.message.content, content.slice(4, 5));
  assert.deepEqual(rows[2].process[0].message.content, content.slice(5));
  const flat = rows.flatMap(row => [...row.process, ...(row.answer ? [row.answer] : [])]);
  assert.deepEqual(flat.flatMap(fragment => fragment.message.content), content);
  assert.equal(new Set(flat.map(key)).size, flat.length);
  assert.equal(new Set(rows.map(row => row.display === "fold" ? row.key : key(row.item))).size, rows.length);
  assert.deepEqual(flat.filter(fragment => fragment.historyActions).map(fragment => fragment.message.content[0].text), ["Вторая реплика"]);
  assert.deepEqual(message, original, "display grouping cannot mutate session/model history");
});

test("live fragment identities survive appended text, tools and commit", () => {
  const first = item(0, "assistant", [{ type: "thinking", thinking: "Thoughts" }, { type: "text", text: "Начинаю" }]);
  const next = item(0, "assistant", [...first.message.content.slice(0, 1), { type: "text", text: "Начинаю проверку" },
    { type: "toolCall", id: "check", name: "read", arguments: {} }]);
  const committed = { ...next, message: { ...next.message, stopReason: "toolUse" } };
  const initial = build([first])[0], updated = build([next])[0], saved = build([committed])[0];
  assert.equal(initial.key, updated.key);
  assert.equal(updated.key, saved.key);
  assert.equal(key(initial.answer), key(updated.answer));
  assert.equal(key(updated.answer), key(saved.answer));
});

test("plain string replies also stay visible between process groups", () => {
  const messages = [item(0, "assistant", "Проверяю"),
    item(1, "assistant", [{ type: "thinking", thinking: "More thoughts" }]),
    item(2, "assistant", "Готово")];
  const rows = build(messages);
  assert.equal(rows[0].item.message.content, "Проверяю");
  assert.equal(rows[1].answer.message.content, "Готово");
});

test("a delayed tool result cannot replace the row the assistant is already streaming into", () => {
  const thought = item(3, "assistant", [{ type: "thinking", thinking: "Comparing the results" }]);
  const delayed = item(2, "toolResult", []);
  delayed.message.toolCallId = "previous-tool";
  const before = build([thought]);
  const after = build([delayed, thought]);
  assert.equal(after[0].key, before[0].key);
  assert.equal(currentTranscriptFold(after, true, false), before[0].key);
  assert.equal(currentTranscriptFold(after, true, true), undefined);
});

test("history overlap consumes only the number of saved messages with the same timestamp", () => {
  const first = { role: "assistant", timestamp: 30, content: "First reply" };
  const second = { role: "assistant", timestamp: 30, content: "Second reply" };
  const history = { rows: [{ id: "known", position: 0, message: first }], total: 1, marks: [] };
  const messages = mergeTranscriptMessages([first, second], history, false);
  assert.deepEqual(messages.map(message => message.content), ["First reply", "Second reply"]);
  const rows = historyTimeline(messages, history, false);
  assert.equal(transcriptItemKey(rows[0], 0), "history:known:whole");
  assert.notEqual(transcriptItemKey(rows[0], 0), transcriptItemKey(rows[1], 0));
});

test("calls without server IDs keep the same identity when assistant text splits the message", () => {
  const message = item(0, "assistant", [
    { type: "toolCall", name: "read" }, { type: "text", text: "Next file" }, { type: "toolCall", name: "read" },
  ]);
  const original = transcriptToolCalls(message).map(call => call.id);
  assert.equal(new Set(original).size, 2);
  assert.deepEqual(split(message).flatMap(fragment => transcriptToolCalls(fragment).map(call => call.id)), original);
});

test("film origin is relative to its actual scroller, including borders", () => {
  const film = { getBoundingClientRect: () => ({ top: -950 }) };
  const scroll = { getBoundingClientRect: () => ({ top: 80 }), scrollTop: 1100, clientTop: 2 };
  assert.equal(offset(film, scroll), 68);
});

test("virtualized rows use normal flow, not independent overflow below the thread", () => {
  const frame = /\.virtual-film-frame\s*\{([^}]+)\}/.exec(css)?.[1];
  assert.ok(frame);
  assert.doesNotMatch(frame, /position:\s*absolute|inset:/);
  const renderer = source.slice(source.indexOf("  const visible: ReactNode[] = [];"));
  assert.doesNotMatch(renderer, /translateY|height: `\$\{layout\.totalHeight/);
  assert.equal((renderer.match(/className="virtual-film-spacer"/g) ?? []).length, 2);
});
