import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";

test("allowed agents inherit access and their own chat, ignore legacy sharing, and stop on revoke", { timeout: 60_000 }, async () => {
  const root = process.env.PI_TEST_APP_ROOT || process.cwd();
  const load = name => import(pathToFileURL(path.join(root, "dist-electron", "electron", name + ".js")));
  const [{ ChatAgents }, { PiRpcProcess }] = await Promise.all([
    load("chat-agents"), load("pi-rpc-process"),
  ]);
  const { imageAttachmentPrompt } = await import(pathToFileURL(path.join(root, "dist-electron/shared/image-attachments.js")));
  const tempRoot = await realpath("C:/AI_Temp");
  const folder = await mkdtemp(path.join(tempRoot, "pi-chat-agents-"));
  const agentDir = path.join(folder, "agent");
  const enginePath = path.join(root, "resources/pi-engine/worker.mjs");
  const stateFile = path.join(folder, "desktop-state.json");
  const blockedFile = path.join(folder, "blocked.txt");
  const chat = { id: "main", provider: "fixture", model: "main-model",
    agentContext: { rules: "Legacy chat-specific rules", shareHistory: true } };
  const otherChat = { id: "other", provider: "fixture", model: "main-model" };
  const agentModel = { provider: "fixture", model: "helper-model" };
  const models = ["main-model", "helper-model"].map(id => ({ id, provider: "fixture" }));
  const conversations = [chat, otherChat];
  const writeState = () => writeFile(stateFile, JSON.stringify({ conversations, interfaceLanguage: "en" }));
  const callbacks = [];
  let shouldConfirm = false;
  let markHeldRequest;
  let streamHeldReply;
  const heldRequest = new Promise(resolve => { markHeldRequest = resolve; });
  let markParentRequest;
  const parentRequest = new Promise(resolve => { markParentRequest = resolve; });
  let releaseParent;
  const agentInputs = [];
  const mainInputs = [];
  const agentUpdates = [];
  const notifications = [];
  let helperAvailable = true;
  let mockWaitResults = false;
  let waitCalls = 0;
  let waitsToSend = 0;
  const server = http.createServer(async (req, res) => {
    if (req.method !== "POST") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: models }));
      return;
    }
    const body = JSON.parse(await readStream(req));
    const last = body.messages.findLast(message => !textOf(message)?.includes('<pi_desktop_service_context source="chat-agents">'));
    const text = textOf(last);
    let delta = { role: "assistant", content: "Main response" };
    let finish = "stop";
    if (body.model === "main-model") mainInputs.push(body);
    if (body.model === "main-model" && text === "Parent request in progress") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      releaseParent = () => res.end(`data: ${JSON.stringify({ id: "parent", choices: [{ index: 0, delta, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
      markParentRequest();
      return;
    }
    if (body.model === "main-model" && last.role === "user" && ["Connect the helper", "Connect without a role"].includes(text)) {
      delta = tool("chat_agents", { action: "connect", ...agentModel, ...(text === "Connect the helper" ? { role: "coder" } : {}) });
      finish = "tool_calls";
    }
    if (body.model === "main-model" && last.role === "user" && text === "Disconnect the helper") {
      delta = tool("chat_agents", { action: "disconnect", ...agentModel });
      finish = "tool_calls";
    }
    if (body.model === "main-model" && last.role === "user" && text === "Assign without a session ID") {
      delta = tool("chat_agents", { action: "assign", message: "Invalid assignment" });
      finish = "tool_calls";
    }
    if (body.model === "main-model" && mockWaitResults) {
      if (text === "Wait for the helper's report") waitsToSend = 4;
      if (waitsToSend > 0) {
        waitsToSend--;
        delta = tool("chat_agents", { action: "wait", sessionId: chat.agents[0].sessionId });
        finish = "tool_calls";
      }
    }
    if (body.model === "helper-model") {
      agentInputs.push(body);
      if (text === "Held task") {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ prompt_progress: { total: 240, processed: 120, time_ms: 500 } })}\n\n`);
        streamHeldReply = () => {
          res.write(`data: ${JSON.stringify({ id: "fixture", choices: [{ index: 0, delta: { role: "assistant", content: "Live helper" }, finish_reason: null }],
            timings: { predicted_n: 8, predicted_ms: 200, predicted_per_second: 40 } })}\n\n`);
          setTimeout(() => res.write(`data: ${JSON.stringify({ id: "fixture", choices: [{ index: 0, delta: { content: " reply" }, finish_reason: null }] })}\n\n`), 30);
        };
        markHeldRequest();
        return;
      }
      if (last.role === "user" && text === "Attempt a file write") {
        delta = tool("write", { path: blockedFile, content: "blocked" });
        finish = "tool_calls";
      } else if (text === "Report during parent reply" || text === "Report after parent reply") {
        delta = { role: "assistant", content: text === "Report during parent reply" ? "Parallel result" : "Deferred result" };
      } else {
        delta = { role: "assistant", content: last.role === "tool" ? "Write denied" : "Helper result" };
      }
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const timings = body.model === "helper-model" ? { predicted_n: 25, predicted_ms: 500, predicted_per_second: 50 } : undefined;
    res.end(`data: ${JSON.stringify({ id: "fixture", choices: [{ index: 0, delta, finish_reason: finish }], timings })}\n\ndata: [DONE]\n\n`);
  });
  const agents = new ChatAgents({
    dataDir: folder, agentDir, getConversation: id => conversations.find(conversation => conversation.id === id),
    getAgentConfiguration: async () => ({ models }),
    getConversationWorkingDirectory: async () => folder,
    getConversationWorkspacePaths: async () => [folder],
    getConversationChatDirectory: conversation => path.join(folder, "chats", conversation.id),
    assertManagedSessionFile: file => {
      assert.equal(path.dirname(file), path.join(folder, "main-sessions"));
      return file;
    },
    getEngineEntryPath: () => enginePath, getBuiltinPromptDisabled: () => true,
    availableChatAgentModels: async candidates => candidates.filter(model => helperAvailable || model.model !== agentModel.model),
  }, root, async (id, patch) => {
    const conversation = conversations.find(conversation => conversation.id === id);
    Object.assign(conversation, patch);
    await writeState();
    return conversation;
  }, () => models, (_id, activity) => { if (activity) agentUpdates.push(activity); }, (id, notification) => {
    assert.equal(id, chat.id);
    notifications.push(rpc.request("desktop_chat_agent_result", { notification, continueTurn: true }));
  });
  let rpc;
  let settled;
  try {
    await mkdir(agentDir);
    await writeState();
    await writeFile(path.join(agentDir, "APPEND_SYSTEM.md"), "Fixture global user rules");
    await writeFile(path.join(folder, "AGENTS.md"), "Fixture project rules");
    await writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ packages: [] }));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    await writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: { fixture: {
      baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: "openai-completions", apiKey: "test",
      models: models.map(({ id }) => ({ id, name: id, reasoning: false, input: ["text"], contextWindow: 8192, maxTokens: 1024,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } })),
    } } }));
    rpc = new PiRpcProcess({
      executablePath: process.execPath, enginePath, cwd: folder, agentDir,
      sessionsDir: path.join(folder, "main-sessions"), sessionId: chat.id, provider: chat.provider, model: chat.model,
      appRoot: root, goalStatePath: stateFile, isolatedExtensions: [
        path.join(root, "dist-electron/electron/chat-agents-extension.js"),
        path.join(root, "resources/pi-loop-police/extensions/index.ts"),
      ],
      mcpEntryPath: "", mcpDirectTools: [],
      onGoalRequest: request => {
        if (mockWaitResults && request.params.action === "wait") {
          const status = ++waitCalls < 3 ? "running" : "done";
          return { sessionId: request.params.sessionId, status };
        }
        return agents.request(chat.id, request.params);
      },
      onEvent: event => { if (event.type === "agent_settled") settled?.(); },
      onExtensionUi: request => {
        callbacks.push(request);
        rpc.sendExtensionUiResponse({ id: request.id, confirmed: shouldConfirm });
      },
      onExit() {},
    });
    await rpc.start();
    const state = await rpc.request("get_state", {}, 15_000);
    assert.equal(state.model.id, chat.model);
    chat.sessionFile = state.sessionFile;
    const prompt = async text => {
      const done = new Promise(resolve => { settled = resolve; });
      await rpc.request("prompt", { message: text }, 15_000);
      await done;
    };
    const awaitNotification = async count => {
      for (let attempt = 0; attempt < 120 && notifications.length < count; attempt++)
        await new Promise(resolve => setTimeout(resolve, 25));
      assert.equal(notifications.length, count);
      await notifications[count - 1];
    };
    await assert.rejects(agents.request(chat.id, { action: "connect", ...agentModel, role: "coder" }), /отметьте/);
    helperAvailable = false;
    assert.deepEqual(await agents.availableModels(chat.id), []);
    await assert.rejects(agents.control(chat.id, { action: "allow", allowed: true, ...agentModel }), /недоступна/);
    helperAvailable = true;
    assert.deepEqual(await agents.availableModels(chat.id), [agentModel]);
    await agents.control(chat.id, { action: "allow", allowed: true, ...agentModel });
    await assert.rejects(agents.control(chat.id, { action: "connect", ...agentModel, role: "coder" }), /Неверная команда/);
    helperAvailable = false;
    await assert.rejects(agents.request(chat.id, { action: "connect", ...agentModel, role: "coder" }), /недоступна/);
    helperAvailable = true;
    await assert.rejects(agents.control(chat.id, { action: "role", ...agentModel, role: "coder" }), /Неверная команда/);
    await assert.rejects(agents.request(chat.id, { action: "connect", ...agentModel }), /Укажите роль/);
    await assert.rejects(agents.request(chat.id, { action: "connect", ...agentModel, role: "invalid" }), /Укажите роль/);
    assert.deepEqual(agents.activities(chat.id), []);
    await prompt("Connect without a role");
    assert.deepEqual(agents.activities(chat.id), []);
    assert.equal(chat.agentRoles, undefined);
    assert.deepEqual((await agents.request(chat.id, { action: "status" })).models, [agentModel]);
    await prompt("Connect the helper");
    assert.ok(mainInputs[0].tools.some(item => item.function.name === "chat_agents" && item.function.parameters.properties.role));
    assert.ok(mainInputs[0].messages.some(message => textOf(message)?.includes("send any required fixes and follow-up changes")));
    assert.equal(callbacks.length, 0, "Connecting should not require a separate confirmation");
    const [{ sessionId }] = agents.activities(chat.id);
    const savedRole = [{ ...agentModel, role: "coder" }];
    assert.deepEqual(JSON.parse(await readFile(stateFile, "utf8")).conversations[0].agentRoles, savedRole);
    assert.ok(mainInputs.at(-1).messages.some(message => textOf(message)?.includes('"role":"coder"')));
    await assert.rejects(agents.request(otherChat.id, { action: "assign", sessionId, message: "Other chat" }), /не подключён/);
    await assert.rejects(agents.request(chat.id, { action: "assign", message: "Invalid assignment" }), /sessionId/);
    await prompt("Assign without a session ID");
    const invalid = (await rpc.request("get_messages")).messages.findLast(message => message.role === "toolResult");
    assert.equal(invalid.isError, true);
    assert.match(textOf(invalid), /Validation failed.*\n[\s\S]*sessionId/i);
    const work = { action: "assign", sessionId, message: "Attempt a file write" };
    await assert.rejects(agents.request(chat.id, work), /разрешите работу/);
    chat.access = { mode: "confirm", phase: "approved", revision: 1, proposal: { description: "Agent investigation" } };
    await writeState();
    await assert.rejects(agents.request(chat.id, work), /разрешите работу/);
    assert.equal(agentInputs.length, 0);
    assert.deepEqual(chat.agentRoles, savedRole);
    chat.access.started = true;
    chat.planning = { phase: "draft", revision: 1, content: "" };
    await writeState();
    const hiddenAttachment = "C:/fixture/private-attachment.png";
    await prompt("Earlier text in the parent chat" + imageAttachmentPrompt([{ id: "image", name: "private-attachment.png", path: hiddenAttachment }]));
    await assert.rejects(agents.request(chat.id, { action: "context", sessionId, shareHistory: true }), /Неизвестное действие/);
    await assert.rejects(agents.control(chat.id, { ...agentModel, action: "context", rules: "Updated rules", shareHistory: true }), /Неверная команда агента/);
    await assert.rejects(agents.request(chat.id, { ...work, role: "reviewer" }), /Роль можно выбрать только/);
    await assert.rejects(agents.request(chat.id, { ...work, action: "send", role: "reviewer" }), /Роль можно выбрать только/);
    await agents.request(chat.id, { action: "connect", ...agentModel, role: "reviewer" });
    assert.deepEqual(chat.agentRoles, savedRole, "Connecting again cannot change the active role");
    assert.equal((await agents.request(chat.id, work)).status, "running");
    assert.equal((await agents.request(chat.id, { action: "wait", sessionId })).result, "Write denied");
    await assert.rejects(readFile(blockedFile), { code: "ENOENT" });
    const history = await agents.history(chat.id, sessionId);
    assert.ok(history.rows.some(({ message }) => message?.role === "toolResult" && message.toolName === "write"));
    assert.ok(history.rows.some(({ message }) => message?.role === "assistant" && textOf(message) === "Write denied"));
    const taskMark = history.marks.find(mark => history.rows.some(row => row.id === mark.id && row.message?.role === "user" && textOf(row.message) === "Attempt a file write"));
    assert.ok(taskMark);
    const taskPage = await agents.history(chat.id, sessionId, { direction: "at", id: taskMark.id });
    assert.ok(taskPage.rows.some(row => row.id === taskMark.id && textOf(row.message) === "Attempt a file write"));
    assert.equal(agents.activities(chat.id)[0].tokenSpeed, "⚡ Средний TPS: 50.0 tok/s");
    const agentSystem = input => input.messages.filter(message => message.role === "system").map(textOf).join("\n");
    assert.match(agentSystem(agentInputs[0]), /Assigned role: coder/);
    assert.deepEqual((await agents.request(chat.id, { action: "status" })).models, [{ ...agentModel, sessionId, role: "coder" }]);
    assert.match(agentSystem(agentInputs[0]), /Fixture global user rules/);
    assert.match(agentSystem(agentInputs[0]), /Fixture project rules/);
    const saved = JSON.parse(await readFile(stateFile, "utf8")).conversations;
    assert.deepEqual(saved[0].agentRoles, savedRole);
    assert.equal(saved[1].agentRoles, undefined);
    await agents.request(chat.id, { action: "send", sessionId, message: "Follow-up task" });
    assert.equal((await agents.request(chat.id, { action: "wait", sessionId })).result, "Helper result");
    assert.ok(agentInputs.at(-1).messages.some(message => textOf(message) === "Attempt a file write"));
    assert.match(agentSystem(agentInputs.at(-1)), /Assigned role: coder/);
    for (const input of agentInputs) {
      assert.doesNotMatch(input.messages.map(textOf).join("\n"), /Legacy chat-specific rules|Earlier text in the parent chat|private-attachment\.png/);
    }
    assert.ok(textOf(agentInputs.at(-1).messages.at(-1)).endsWith("Follow-up task"));
    const agentFolder = path.join(folder, "chats", chat.id, "agents", sessionId);
    const log = (await readdir(agentFolder)).find(file => file.endsWith(".jsonl"));
    assert.doesNotMatch(await readFile(path.join(agentFolder, log), "utf8"), /Earlier text in the parent chat/);
    assert.equal(notifications.length, 0, "An explicit active wait already delivers the result");

    const runningParent = prompt("Parent request in progress");
    await parentRequest;
    await agents.request(chat.id, { action: "assign", sessionId, message: "Report during parent reply" });
    await awaitNotification(1);
    assert.doesNotMatch(agentInputs.at(-1).messages.map(textOf).join("\n"), /Legacy chat-specific rules|Earlier text in the parent chat/);
    assert.doesNotMatch(agentSystem(agentInputs.at(-1)), /Updated fixture rules/);
    assert.match(agentSystem(agentInputs.at(-1)), /Assigned role: coder/);
    releaseParent();
    await runningParent;
    assert.ok(mainInputs.at(-1).messages.some(message => textOf(message)?.includes('"result":"Parallel result"')),
      "A completion follows the current reply without a second user prompt or a wait call");
    const beforeIdleResult = mainInputs.length;
    await agents.request(chat.id, { action: "assign", sessionId, message: "Report after parent reply" });
    await awaitNotification(2);
    assert.equal(mainInputs.length, beforeIdleResult, "An idle completion does not start another run");
    assert.equal((await rpc.request("get_messages")).messages.filter(message => message.customType === "desktop_chat_agent_completion"
      && textOf(message).includes('"result":"Deferred result"')).length, 1);
    await prompt("Read the agent results");
    assert.equal(mainInputs.at(-1).messages.filter(message => textOf(message)?.includes('"result":"Deferred result"')).length, 1);

    await agents.request(chat.id, { action: "assign", sessionId, message: "Held task" });
    await heldRequest;
    for (let attempt = 0; attempt < 40 && !agents.activities(chat.id)[0].workingMessage; attempt++)
      await new Promise(resolve => setTimeout(resolve, 25));
    assert.match(agents.activities(chat.id)[0].workingMessage, /Prefilling.*50%/);
    streamHeldReply();
    const hasLiveReply = activity => activity.liveMessage && textOf(activity.liveMessage) === "Live helper reply";
    for (let attempt = 0; attempt < 40 && !agentUpdates.some(hasLiveReply); attempt++)
      await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(agents.activities(chat.id)[0].tokenSpeed, "⚡ TPS: 40.0 tok/s");
    assert.equal(agents.activities(chat.id)[0].workingMessage, undefined);
    assert.ok(agentUpdates.some(hasLiveReply));
    assert.equal((await agents.request(chat.id, { action: "status" })).activities[0].liveMessage, undefined);
    await agents.control(chat.id, { action: "allow", allowed: false, ...agentModel });
    assert.deepEqual(agents.activities(chat.id), []);
    assert.deepEqual((await agents.request(chat.id, { action: "status" })).models, []);
    assert.equal(notifications.length, 2, "Revoking a held agent must not trigger the parent");
    await assert.rejects(agents.request(chat.id, { action: "assign", sessionId, message: "Retry" }), /не подключён/);
    await agents.control(chat.id, { action: "allow", allowed: true, ...agentModel });
    assert.deepEqual((await agents.request(chat.id, { action: "status" })).models, savedRole);
    assert.deepEqual(agents.activities(chat.id), []);
    await prompt("Connect the helper");
    const [active] = agents.activities(chat.id);
    assert.ok(active);
    mockWaitResults = true;
    await prompt("Wait for the helper's report");
    mockWaitResults = false;
    const waits = (await rpc.request("get_messages")).messages.filter(message => message.role === "toolResult" && message.toolName === "chat_agents").slice(-4);
    assert.equal(waitCalls, 3, "The wait delivering completion must run, and the extra wait must be blocked");
    assert.deepEqual(waits.slice(0, 3).map(message => JSON.parse(textOf(message)).status), ["running", "running", "done"]);
    assert.match(textOf(waits[3]), /TOOL CALL LOOP/);
    await prompt("Disconnect the helper");
    assert.equal(callbacks.at(-1)?.method, "confirm");
    assert.equal(agents.activities(chat.id)[0]?.sessionId, active.sessionId);
    shouldConfirm = true;
    await prompt("Disconnect the helper");
    assert.deepEqual(agents.activities(chat.id), []);
  } finally {
    await agents.shutdown();
    await rpc?.stop();
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    assert.equal(path.dirname(await realpath(folder)), tempRoot);
    await rm(folder, { recursive: true, force: true });
  }
});

async function readStream(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function tool(name, args) {
  return { role: "assistant", tool_calls: [{ index: 0, id: "call_" + name, type: "function",
    function: { name, arguments: JSON.stringify(args) } }] };
}

function textOf(message) {
  return typeof message.content === "string" ? message.content : message.content?.map(part => part.text).join("");
}
