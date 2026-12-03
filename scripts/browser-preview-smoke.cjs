// Run with Electron after building both the renderer and desktop code.
const { app, BrowserWindow, ipcMain, webContents } = require("electron");
const assert = require("node:assert/strict");
const { mkdtempSync, writeFileSync } = require("node:fs");
const { createServer } = require("node:http");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { setTimeout: delay } = require("node:timers/promises");

const root = path.resolve(__dirname, "..");
const temporary = mkdtempSync(path.join(tmpdir(), "pi-browser-preview-"));
const resultPath = path.join(temporary, "result.json");
app.setPath("userData", temporary);

app.whenReady().then(async () => {
  const watchdog = setTimeout(() => { writeFileSync(resultPath, '{"error":"Timed out"}'); app.exit(1); }, 45000);
  let manager, window, server, phase = "startup";
  let exitCode = 0;
  try {
    const { BrowserManager } = await import(pathToFileURL(path.join(root, "dist-electron/electron/browser-manager.js")));
    const now = Date.now();
    const updatedAt = new Date(now).toISOString();
    const longDocument = Array.from({ length: 60 }, (_, index) => `Test note ${index + 1}`).join("\n\n");
    const conversation = { id: "preview", title: "Browser preview", status: "working", createdAt: updatedAt, updatedAt,
      plan: { execution: "active", revision: 1, updatedAt, steps: Array.from({ length: 40 }, (_, index) => ({ step: `Step ${index + 1}`, status: "pending" })) },
      planning: { phase: "working", revision: 1, updatedAt, content: longDocument },
      notebook: { revision: 1, updatedAt, content: longDocument } };
    const messages = [
      { role: "assistant", content: [{ type: "text", text: Array.from({ length: 42 }, (_, index) => `Earlier note ${index + 1}`).join("\n\n") }], timestamp: now - 1 },
      { role: "user", content: "Check the schedule", timestamp: now },
    ];
    const state = { isStreaming: true, isCompacting: false, thinkingLevel: "medium", steeringMessages: [], followUpMessages: [] };
    const preload = path.join(root, "dist-electron/electron/preload.cjs");
    window = new BrowserWindow({ show: false, width: 1800, height: 800, webPreferences: { preload, contextIsolation: true, backgroundThrottling: false } });
    // Keep the smoke window off the user's desktop while exercising the same capture surface.
    window.isVisible = () => true;
    const renderer = window.webContents;
    manager = new BrowserManager(temporary, () => window, browser => renderer.send("desktop:browser-changed", browser));
    let frameRequests = 0, deliveredFrames = 0, bytes = 0;
    ipcMain.handle("desktop:browser-preview-frame", async (_event, ...args) => {
      frameRequests++;
      const frame = await manager.previewFrame(...args);
      if (frame?.jpeg) { deliveredFrames++; bytes += frame.jpeg.length; }
      return frame;
    });
    ipcMain.handle("desktop:bootstrap", () => ({ interfaceLanguage: "en", projects: [], conversations: [conversation], archivedConversations: [], activeConversationId: conversation.id, dataDir: temporary, sessionsDir: temporary }));
    ipcMain.handle("desktop:open-conversation", () => ({ conversation, messages, state, models: [], thinkingLevels: ["medium"], commands: [], entries: [], compactions: [], queuedPrompts: [], extensionState: { extensionPaths: [], activeTools: [], tools: [], commandDiagnostics: [], shortcutDiagnostics: [], errors: [] }, extensionUi: { statuses: {}, widgets: [], headerLines: [], footerLines: [], workingVisible: true, pendingDialogs: [] } }));
    ipcMain.handle("desktop:browser", (_event, command) => manager.ui(command));
    for (const [channel, reply] of [["pi:set-editor-text"], ["desktop:get-model-servers", []], ["desktop:get-notebook-limit", 12000], ["desktop:project-location-issues", []], ["desktop:background-app-runs", []]]) ipcMain.handle(channel, () => reply);

    server = createServer((_request, response) => {
      response.setHeader("Content-Type", "text/html");
      response.end(`<!doctype html><title>Schedule test</title><style>
        body { margin: 0; height: 2200px; font: 20px system-ui; background: repeating-linear-gradient(#fff 0 78px,#e6f4f2 79px 92px); }
        aside { position: fixed; width: 190px; height: 100%; padding: 18px; background: #222b33; color: white; }
        main { margin-left: 245px; padding: 36px; } button { padding: 12px 20px; } output { display: block; margin-top: 20px; }
        .moving { position: fixed; left: 248px; bottom: 60px; width: 28px; height: 28px; background: #166956; animation: slide .7s infinite alternate linear; }
        @keyframes slide { to { transform: translateX(325px); } }
        </style><aside>Projects</aside><main><h1>Schedule</h1><p>Monday · Tuesday · Wednesday · Thursday</p>
        <button onclick="document.querySelector('output').value='Checked'">Review schedule</button><output>Ready</output></main><div class="moving"></div>`);
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    await window.loadFile(path.join(root, "dist/index.html"));
    const js = script => renderer.executeJavaScript(script);
    const waitFor = async expression => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        if (await js(expression)) return;
        await delay(25);
      }
      throw new Error(`Not observed: ${expression}`);
    };
    await waitFor("document.body.textContent.includes('Check the schedule')");
    assert.equal(manager.state().conversationId, conversation.id);
    await delay(300);
    assert.equal(frameRequests, 0, "ordinary chat must not poll for frames");

    const send = event => {
      if (event.type === "message_end") messages.push(event.message);
      if (event.type === "agent_settled") Object.assign(state, event.state);
      renderer.send("pi:event", { conversationId: conversation.id, event });
      manager.observeAgentEvent(conversation.id, event);
    };
    const browserCall = (id, name = "browser") => send({ type: "message_end", message: { role: "assistant",
      content: [{ type: "toolCall", id, name, arguments: {} }], stopReason: "toolUse", timestamp: Date.now() } });

    phase = "reasoning around web search";
    const foldStates = () => js("[...document.querySelectorAll('.process-fold-head')].map(button => button.getAttribute('aria-expanded') === 'true')");
    const searchMessageTime = Date.now();
    send({ type: "message_start", message: { role: "assistant", content: [], timestamp: searchMessageTime } });
    send({ type: "message_update", assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
    send({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "Preparing a search" } });
    await waitFor("document.querySelector('.thinking-block')?.textContent.includes('Preparing a search')");
    assert.deepEqual(await foldStates(), [], "reasoning appears inline as soon as it starts");
    const searchRowKey = await js("document.querySelector('.thinking-block').closest('[data-virtual-key]').dataset.virtualKey");
    send({ type: "message_end", message: { role: "assistant", content: [
      { type: "thinking", thinking: "Preparing a search" }, { type: "toolCall", id: "search", name: "web_search", arguments: { query: "schedule" } },
    ], stopReason: "toolUse", timestamp: searchMessageTime } });
    send({ type: "message_end", message: { role: "toolResult", toolCallId: "search", toolName: "web_search", isError: true,
      content: [{ type: "text", text: "Search unavailable" }], timestamp: Date.now() } });
    send({ type: "message_end", message: { role: "assistant", content: [
      { type: "thinking", thinking: "Continuing after the search" }, { type: "toolCall", id: "discovery", name: "codemode", arguments: {} },
    ], stopReason: "toolUse", timestamp: Date.now() } });
    await waitFor("document.querySelector('.web-activity.settled') && document.querySelector('.thinking-block')?.textContent.includes('Continuing after the search')");
    assert.equal(await js("document.querySelector('.web-activity').closest('[data-virtual-key]').dataset.virtualKey"), searchRowKey);
    assert.deepEqual(await foldStates(), [false], "only past reasoning gets a disclosure button");
    await js("document.querySelector('.process-fold-head').click()");
    assert.deepEqual(await foldStates(), [true], "the user can still expand older reasoning");
    await js("document.querySelector('.process-fold-head').click()");
    send({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "I will continue in the browser." }],
      stopReason: "toolUse", timestamp: Date.now() } });
    await waitFor("document.querySelector('.thread').textContent.includes('I will continue in the browser.')");
    assert.deepEqual(await foldStates(), [false, false], "visible assistant text closes the preceding automatic fold");

    phase = "live frame and pointer";
    const layoutBeforeBrowser = await js(`(() => {
      const thread = document.querySelector('.thread').getBoundingClientRect();
      const main = document.querySelector('.main-panel').getBoundingClientRect();
      return { x: thread.left, width: thread.width, center: main.left + main.width / 2 };
    })()`);
    assert.ok(Math.abs(layoutBeforeBrowser.x + layoutBeforeBrowser.width / 2 - layoutBeforeBrowser.center) < 1);
    browserCall("first-browser");
    const { tab } = await manager.request(conversation.id, { action: "open", url: `http://127.0.0.1:${server.address().port}/`, previewToolCallId: "first-browser" });
    const request = (action, params = {}) => manager.request(conversation.id, { action, tabId: tab.id, previewToolCallId: "first-browser", ...params });
    await request("wait");
    const page = webContents.getAllWebContents().find(contents => contents.id !== renderer.id);
    const capture = page.capturePage.bind(page);
    let captures = 0;
    page.capturePage = (...args) => { captures++; return capture(...args); };
    await request("click", { locator: { role: "button", name: "Review schedule" }, label: "Checking the schedule", summary: "Checked the schedule" });
    await waitFor("document.querySelector('.browser-preview-viewport img')?.naturalWidth > 200 && document.querySelector('.browser-preview-pointer:not([hidden])')?.style.left");
    assert.equal(await js("document.querySelectorAll('.chat-timeline button').length"), 2, "one user message and the end are both navigable");
    assert.equal(await js("getComputedStyle(document.querySelector('.conversation-scroll')).scrollbarWidth"), "none");
    assert.deepEqual(await js(`(() => {
      const thread = document.querySelector('.thread').getBoundingClientRect();
      const main = document.querySelector('.main-panel').getBoundingClientRect();
      return { x: thread.left, width: thread.width, center: main.left + main.width / 2 };
    })()`), layoutBeforeBrowser, "a wide window has room for the preview without shifting chat");
    await waitFor("document.querySelector('.browser-preview-live strong')?.textContent === 'Checking the schedule'");
    assert.equal(await page.executeJavaScript("document.querySelector('output').value"), "Checked");
    await request("scroll", { x: 400, y: 380, deltaY: 400 });
    assert.ok(await page.executeJavaScript("new Promise(resolve => setTimeout(() => resolve(scrollY), 250))") > 0);
    await request("scroll", { x: 400, y: 380, deltaY: -400 });
    await delay(240);
    writeFileSync(path.join(temporary, "live.png"), (await renderer.capturePage()).toPNG());

    phase = "performance and collapse";
    const profile = async duration => {
      const start = performance.now(), cpu = process.cpuUsage(), firstCapture = captures, firstFrame = deliveredFrames, firstBytes = bytes;
      const latencies = [];
      while (performance.now() - start < duration) {
        await request("move", { x: 400 + latencies.length, y: 480 });
        const tick = performance.now();
        await js("document.querySelector('.composer').getBoundingClientRect().width");
        latencies.push(performance.now() - tick);
        await delay(115);
      }
      const usage = process.cpuUsage(cpu);
      const elapsed = performance.now() - start;
      latencies.sort((a, b) => a - b);
      return { samples: latencies.length, captures: captures - firstCapture, frames: deliveredFrames - firstFrame, ms: Math.round(elapsed),
        bytes: bytes - firstBytes, mainCpuMs: Math.round((usage.user + usage.system) / 1000),
        rendererP95Ms: Number(latencies[Math.floor(latencies.length * .95)].toFixed(1)) };
    };
    const toggle = () => js("document.querySelector('.browser-preview-toggle').click()");
    await toggle();
    await waitFor("!document.querySelector('.browser-preview-viewport')");
    await delay(200);
    const collapsed = await profile(4000);
    assert.equal(collapsed.captures, 0);
    await toggle();
    await waitFor("document.querySelector('.browser-preview-viewport img')?.naturalWidth > 0");
    const active = await profile(4000);
    assert.ok(active.frames >= 10 && active.captures <= Math.ceil(active.ms / 125) + 1, JSON.stringify(active));
    await request("viewport", { width: 1920, height: 1080 });
    const large = await profile(3000);
    assert.ok(large.frames >= 5 && large.captures <= Math.ceil(large.ms / 250) + 1, JSON.stringify(large));
    await request("viewport-reset");

    phase = "shared sidebar layout";
    const measurePanel = (cardSelector, contentSelector) => js(`(() => {
      const card = document.querySelector('${cardSelector}').getBoundingClientRect();
      const live = document.querySelector('.conversation-side .browser-preview-live').getBoundingClientRect();
      const scroll = document.querySelector('${contentSelector}');
      return { aligned: Math.abs(card.left - live.left) < 1 && Math.abs(card.right - live.right) < 1,
        width: live.width, clear: card.bottom <= live.top && live.bottom <= innerHeight,
        scrollable: scroll.scrollHeight > scroll.clientHeight, height: card.height };
    })()`);
    const checklistLayout = () => measurePanel(".plan-panel", ".plan-body");
    const notebookLayout = () => measurePanel(".notebook-panel", ".notebook-content");
    const assertLayout = async measure => {
      const geometry = await measure();
      assert.equal(geometry.width, 320);
      assert.ok(geometry.aligned && geometry.clear && geometry.scrollable, JSON.stringify(geometry));
    };
    await assertLayout(checklistLayout);
    await js(`document.querySelector('[aria-label="Notebook"]').click()`);
    await waitFor("document.querySelector('.notebook-panel')");
    await assertLayout(notebookLayout);
    await js(`document.querySelector('[aria-label="Implementation plan"]').click()`);
    await waitFor("document.querySelector('.planning-panel')");
    await assertLayout(notebookLayout);
    await js(`document.querySelector('[aria-label="Implementation plan"]').click()`);
    await waitFor("document.querySelector('.plan-panel')");
    window.setContentSize(1100, 680);
    await waitFor("innerWidth === 1100 && getComputedStyle(document.querySelector('.conversation-side')).position !== 'absolute'");
    await assertLayout(checklistLayout);
    window.setContentSize(1480, 800);
    await waitFor("innerWidth === 1480 && getComputedStyle(document.querySelector('.conversation-side')).position === 'absolute'");

    phase = "independent chat scrolling";
    const scroller = "document.querySelector('.conversation-scroll')";
    const previewTop = await js("document.querySelector('.browser-preview-live').getBoundingClientRect().top");
    const scrollBefore = await js(`${scroller}.scrollTop`);
    await js(`${scroller}.scrollTop = 0`);
    assert.equal(await js("document.querySelector('.browser-preview-live').getBoundingClientRect().top"), previewTop);
    assert.equal(await js("document.querySelector('.thread .browser-preview-live')"), null);
    await js(`${scroller}.scrollTop = ${scrollBefore}`);

    phase = "same tab and continuous preview during reasoning";
    await js("document.querySelector('.browser-preview-viewport').click()");
    await waitFor("document.querySelector('.browser-panel')");
    assert.equal(manager.state().activeTabId, tab.id);
    assert.ok(!page.isDestroyed());
    await manager.ui({ action: "hide" });
    const first = manager.state().previews[0];
    const thoughts = { type: "thinking", thinking: "Comparing the schedule with the plan" };
    send({ type: "message_update", assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
    send({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: thoughts.thinking } });
    const laterThinking = `[...document.querySelectorAll('.thinking-block')].find(block => block.textContent.includes('${thoughts.thinking}'))`;
    await waitFor(`(${scroller}.scrollTop = ${scroller}.scrollHeight, ${laterThinking}?.closest('.process-fold'))`);
    const laterFoldKey = `${laterThinking}?.closest('[data-virtual-key]')?.dataset.virtualKey`;
    const foldDuringPreview = await js(laterFoldKey);
    const liveFold = `${laterThinking}?.closest('.process-fold')`;
    assert.equal(await js(`${liveFold}?.querySelectorAll('.process-fold-head').length`), 0);
    assert.ok(await js(`Array.from(${liveFold}.querySelectorAll('.tool-card-head')).some(card => card.textContent.includes('browser'))`),
      "the opening call and later reasoning stay together while the preview is live");
    send({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 1 } });
    const reasoningFrames = deliveredFrames;
    await delay(1800);
    assert.equal(manager.state().previews.find(p => p.active)?.id, first.id);
    const framesDuringReasoning = deliveredFrames - reasoningFrames;
    assert.ok(framesDuringReasoning >= 6, "animated page continues to stream during a gap between browser calls");
    const constrainedHeight = (await checklistLayout()).height;
    send({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "I will verify another section." } });
    await waitFor("document.querySelector('.browser-preview-thumbnail img')?.naturalWidth > 0 && !document.querySelector('.browser-preview-viewport')");
    assert.equal(await js(laterFoldKey), foldDuringPreview, "the thumbnail leaves subsequent reasoning in the same transcript row");
    assert.ok(await js(`document.querySelector('.plan-panel').getBoundingClientRect().height > ${constrainedHeight}`));
    assert.ok(await js(`(() => { const card = document.querySelector('.browser-preview');
      const later = [...document.querySelectorAll('.thread p')].find(p => p.textContent === '${thoughts.thinking}');
      return later && !card.querySelector('button, a') && Boolean(card.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING); })()`));
    assert.equal(await js("document.querySelector('.browser-preview strong').textContent"), "Checked the schedule");
    const idleRequests = frameRequests, idleCaptures = captures;
    await delay(500);
    assert.equal(frameRequests, idleRequests);
    assert.equal(captures, idleCaptures);

    phase = "return to the same tab later in the chat";
    send({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "I will verify another section." }], timestamp: Date.now(), stopReason: "toolUse" } });
    browserCall("second-browser-parent", "codemode");
    await request("move", { x: 490, y: 430, previewToolCallId: "child-browser", previewAnchorToolCallId: "second-browser-parent", label: "Reviewing another section" });
    await waitFor("document.querySelectorAll('.browser-preview').length === 2 && document.querySelector('.browser-preview-live strong')?.textContent === 'Reviewing another section'");
    const second = manager.state().previews[1];
    assert.equal(second.anchorToolCallId, "second-browser-parent");
    assert.notEqual(first.id, second.id);
    await waitFor("document.querySelector('.browser-preview-viewport img')?.naturalWidth > 0");
    send({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Schedule verified." } });
    await waitFor("document.querySelectorAll('.browser-preview-thumbnail img').length === 2 && !document.querySelector('.browser-preview-live')");
    const answer = { role: "assistant", content: [{ type: "text", text: "Schedule verified." }], timestamp: Date.now(), stopReason: "stop" };
    send({ type: "message_end", message: answer });
    send({ type: "agent_settled", state: { ...state, isStreaming: false } });
    await waitFor("document.querySelector('.browser-preview-thumbnail img')?.naturalWidth > 0 && [...document.querySelectorAll('article.assistant')].at(-1)?.textContent.includes('Schedule verified.')");
    assert.ok(await js(`(() => { const card = document.querySelector('.browser-preview'); const answer = [...document.querySelectorAll('article.assistant')].at(-1);
      return !card.querySelector('button, a') && Boolean(card.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING); })()`));
    await js("document.querySelector('.browser-preview-thumbnail img').decode()");
    // A never-shown window can still have an older compositor frame queued.
    await renderer.capturePage();
    await delay(180);
    writeFileSync(path.join(temporary, "finished.png"), (await renderer.capturePage()).toPNG());

    phase = "reopen the completed transcript";
    await window.loadFile(path.join(root, "dist/index.html"));
    await waitFor("document.querySelector('.thread')?.textContent.includes('Schedule verified.') && document.querySelector('.web-activity.settled')");
    assert.equal(await js("document.querySelectorAll('.web-activity').length"), 1);
    assert.equal(await js("document.querySelectorAll('.process-fold-head[aria-expanded=true]').length"), 0);

    phase = "handoff and isolation";
    await request("move", { x: 420, y: 380 });
    const beforeHandoff = manager.state().previews.at(-1);
    await request("handoff");
    assert.equal(await manager.previewFrame(conversation.id, beforeHandoff.id, 0, true), undefined);
    await manager.ui({ action: "select-chat", conversationId: "another-chat" });
    assert.equal(await manager.previewFrame(conversation.id, second.id, 0, true), undefined);
    writeFileSync(resultPath, JSON.stringify({ passed: true, collapsed, active, large, framesDuringReasoning, savePicturesTo: temporary }));
  } catch (error) {
    exitCode = 1;
    const transcript = await window?.webContents.executeJavaScript("document.querySelector('.thread')?.innerText.slice(-2000)").catch(() => undefined);
    writeFileSync(resultPath, JSON.stringify({ phase, error: error.stack, transcript }));
  } finally {
    clearTimeout(watchdog);
    await manager?.dispose().catch(() => undefined);
    if (window && !window.isDestroyed()) window.destroy();
    server?.close();
    app.exit(exitCode);
  }
});
