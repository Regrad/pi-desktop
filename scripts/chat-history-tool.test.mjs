import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { planRequestSuffix } from "../shared/plan.ts";

const hook = registerHooks({ resolve(specifier, context, next) {
  if (specifier.startsWith(".") && specifier.endsWith(".js") && context.parentURL?.startsWith("file:")) {
    const file = new URL(specifier.replace(/\.js$/, ".ts"), context.parentURL);
    if (existsSync(file)) return next(file.href, context);
  }
  return next(specifier, context);
} });
const { default: chatHistoryExtension } = await import("../electron/chat-history-extension.ts");
hook.deregister();

function fixture() {
  const sessionManager = SessionManager.inMemory();
  let tool;
  chatHistoryExtension({ registerTool(definition) { tool = definition; } });
  const call = async params => JSON.parse((await tool.execute("fixture", params, undefined, undefined, { sessionManager })).content[0].text);
  const user = content => sessionManager.appendMessage({ role: "user", content, timestamp: Date.now() });
  const reply = (text, thinking = "") => sessionManager.appendMessage({ role: "assistant",
    content: [{ type: "thinking", thinking }, { type: "text", text }], timestamp: Date.now(), stopReason: "stop" });
  const search = (query, params) => call({ action: "search", query, ...params });
  const read = (messageId, params) => call({ action: "read", messageId, ...params });
  return { sessionManager, user, reply, search, read };
}

test("searches original messages before compaction and pages older matches", async () => {
  const { sessionManager, user, reply, search, read } = fixture();
  const old = user(`Решили использовать [Фильтр]\nчата.${planRequestSuffix}`);
  const oldReply = reply("Индекс обновляется вручную.", "Hidden thought about [Фильтр] чата");
  const recent = user("Повторно обсудим [фильтр] чата.");
  sessionManager.appendCompaction("We discussed the app.", recent, 1000);
  assert.doesNotMatch(JSON.stringify(sessionManager.buildSessionContext().messages), /Решили использовать/);
  const page = await search("[ФИЛЬТР] чата", { limit: 1 });
  assert.deepEqual(page.matches.map(match => match.messageId), [recent]);
  assert.equal(page.nextBeforeId, recent);
  assert.deepEqual((await search("[фильтр] чата", { beforeId: page.nextBeforeId })).matches.map(match => match.messageId), [old]);
  assert.equal((await read(old)).text, "Решили использовать [Фильтр]\nчата.");
  assert.equal((await read(oldReply)).text, "Индекс обновляется вручную.");
  assert.deepEqual((await search("plan request")).matches, []);
  assert.deepEqual((await search("Hidden thought")).matches, []);
});

test("uses the current branch and latest edits and keeps long reads bounded", async () => {
  const { sessionManager, user, reply, search, read } = fixture();
  const root = user("Old wording.");
  const abandoned = reply("Abandoned decision.");
  sessionManager.branch(root);
  sessionManager.appendContextEdit(root, { content: "Revised wording." });
  const removed = reply("Retracted decision.");
  sessionManager.appendContextEdit(removed, null);
  const hidden = sessionManager.appendCustomMessageEntry("service", "Internal marker.", false);
  const longText = `${"a".repeat(5999)}🧪 middle needle ${"b".repeat(7000)}`;
  const long = reply(longText);
  assert.equal((await read(root)).text, "Revised wording.");
  for (const id of [abandoned, removed, hidden]) await assert.rejects(read(id), /unavailable/);
  for (const terms of ["Abandoned", "Old wording", "Retracted", "Internal marker"]) assert.deepEqual((await search(terms)).matches, []);
  const found = (await search("needle")).matches[0];
  assert.equal(found.messageId, long);
  assert.match(found.excerpt, /needle/);
  assert.ok(found.excerpt.length <= 322);
  const first = await read(long);
  assert.equal(first.nextOffset, 5999);
  const second = await read(long, { offset: first.nextOffset });
  const third = await read(long, { offset: second.nextOffset });
  assert.equal(third.nextOffset, null);
  assert.equal(first.text + second.text + third.text, longText);
});
