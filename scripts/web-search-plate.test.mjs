// One web search must own exactly one row of the transcript. Its call and its
// result are separate messages, so an interleaving message can split them across
// two folds; when both folds were keyed by the search id, the virtual film cached
// another row's height and React kept a stale node, repeating the same research
// plate down the chat.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { buildTranscriptDisplay, currentTranscriptFold, historyTimeline } from "../src/chat-transcript.ts";

registerHooks({ resolve(specifier, context, next) {
  if (specifier.startsWith(".") && specifier.endsWith(".js") && context.parentURL) {
    const source = new URL(specifier.slice(0, -3) + ".ts", context.parentURL);
    if (existsSync(source)) return next(source.href, context);
  }
  return next(specifier, context);
} });
const { createTranscriptTools, describeTranscriptFold, indexTranscriptTools } = await import("../src/transcript-tools.ts");

const text = (value) => ({ type: "text", text: value });
const thinking = (value) => ({ type: "thinking", thinking: value });
const call = (id, name) => ({ type: "toolCall", id, name, arguments: {} });
const assistant = (timestamp, content) => ({ role: "assistant", timestamp, content });
function toolResult(id, name, timestamp) {
  return { role: "toolResult", toolCallId: id, toolName: name, timestamp, content: [text("ok")] };
}

function displayOf(messages, live = {}, working = false) {
  const history = indexTranscriptTools(messages);
  const tools = createTranscriptTools(history, live, null, messages.length, working, "Tool");
  const rows = buildTranscriptDisplay(tools.timeline(historyTimeline(messages, undefined, false)), history.inspections);
  const run = { working, streaming: null, turnStart: 0, activeFold: currentTranscriptFold(rows, working, false) };
  return { rows, tools, run, inspections: history.inspections };
}

function foldKeys(display) {
  return display.filter((item) => item.display === "fold").map((item) => item.key);
}

// Every search id promoted into a plate, across all folds of one screen state.
function searchCards({ rows, tools, inspections, run }) {
  return rows.flatMap(row => row.display === "fold"
    ? describeTranscriptFold(row, tools, inspections, run, "").sections.flatMap(section =>
      section.kind === "search" ? section.calls.map(tool => ({ key: row.key, tool })) : []) : []);
}

const platedSearches = display => searchCards(display).map(({ tool }) => tool.id);

test("a search call and its result in different folds never share one row key", () => {
  const display = displayOf([
    { role: "user", content: [text("ищи")], timestamp: 1 },
    assistant(2, [thinking("ага"), call("c1", "bash"), call("c2", "web_search")]),
    { role: "user", content: [text("стой")], timestamp: 3 },
    toolResult("c1", "bash", 4),
    toolResult("c2", "web_search", 5),
  ]);
  const keys = foldKeys(display.rows);
  assert.equal(keys.length, 1, "результат обновляет исходную свёртку и не добавляет пустую плашку");
  assert.equal(new Set(keys).size, keys.length, `ключи свёрток должны быть уникальны: ${keys.join(", ")}`);
  assert.deepEqual(platedSearches(display), ["c2"], "завершённый поиск показывает одну плашку");
});

test("a search keeps one plate in every screen state of a long turn", () => {
  const messages = [{ role: "user", content: [text("начали")], timestamp: 1 }];
  for (let step = 0; step < 30; step += 1) {
    const timestamp = 10 + step * 10;
    // The model narrates between searches, which closes the running fold.
    messages.push(assistant(timestamp, [thinking(`шаг ${step}`), call(`s${step}`, "web_search"), call(`b${step}`, "bash")]));
    messages.push(toolResult(`s${step}`, "web_search", timestamp + 1));
    messages.push(toolResult(`b${step}`, "bash", timestamp + 2));
    if (step % 3 === 2) messages.push(assistant(timestamp + 3, [text(`итог шага ${step}`)]));
  }
  let states = 0;
  for (let end = 1; end <= messages.length; end += 1) {
    const display = displayOf(messages.slice(Math.max(0, end - 60), end));
    const keys = [...foldKeys(display.rows),
      ...display.rows.filter((item) => item.display === "single").map((item, index) => `single:${index}:${item.item.message?.toolCallId ?? item.item.message?.timestamp}`)];
    assert.equal(new Set(keys).size, keys.length, `дубли ключей в состоянии до ${end}: ${keys.filter((k, i) => keys.indexOf(k) !== i).join(", ")}`);
    const plated = platedSearches(display);
    assert.equal(new Set(plated).size, plated.length, `плашки повторяются в состоянии до ${end}: ${plated.join(", ")}`);
    states += 1;
  }
  assert.ok(states > 50, "проверено достаточно состояний экрана");
});

test("a search that is still running keeps its plate before any result exists", () => {
  const display = displayOf([
    { role: "user", content: [text("ищи")], timestamp: 1 },
    assistant(2, [thinking("ищу"), call("live1", "web_search")]),
  ], { live1: { id: "live1", name: "web_search", running: true, startedAt: 2 } }, true);
  const plated = platedSearches(display);
  assert.deepEqual(plated, ["live1"], "выполняющийся поиск остаётся виден");
});

test("a delayed result updates the original search card across narration and reload", () => {
  const search = call("s", "web_search");
  search.arguments = { query: "schedule" };
  const starting = [assistant(10, [thinking("Search first"), search]), assistant(11, [text("I will check a local page next.")])];
  const running = searchCards(displayOf(starting, { s: { id: "s", name: "web_search", running: true, startedAt: 10 } }, true));
  assert.equal(running.length, 1);
  assert.equal(running[0].tool.running, true);
  const loaded = searchCards(displayOf([...starting, toolResult("s", "web_search", 12)]));
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].key, running[0].key);
  assert.equal(loaded[0].tool.running, false);
  assert.deepEqual(loaded[0].tool.args, { query: "schedule" });
  assert.deepEqual(loaded[0].tool.result.content, [text("ok")]);
  assert.deepEqual(platedSearches(displayOf([toolResult("s", "web_search", 12)])), ["s"], "a history page can contain only the result");
});
