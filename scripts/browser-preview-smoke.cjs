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
    const conversation = { id: "preview", title: "Browser preview", status: "working", createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString() };
    const messages = [
      { role: "user", content: "Earlier conversation", timestamp: now - 2 },
      { role: "assistant", content: [{ type: "text", text: Array.from({ length: 42 }, (_, index) => `Earlier note ${index + 1}`).join("\n\n") }], timestamp: now - 1 },
      { role: "user", content: "Check the schedule", timestamp: now },
    ];
    const state = { isStreaming: true, isCompacting: false, thinkingLevel: "medium", steeringMessages: [], followUpMessages: [] };
    const preload = path.join(root, "dist-electron/electron/preload.cjs");
    window = new BrowserWindow({ show: false, width: 1200, height: 800, webPreferences: { preload, contextIsolation: true, backgroundThrottling: false } });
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

    phase = "live frame and pointer";
    const send = event => {
      renderer.send("pi:event", { conversationId: conversation.id, event });
      manager.observeAgentEvent(conversation.id, event);
    };
    const browserCall = (id, name = "browser") => send({ type: "message_end", message: { role: "assistant",
      content: [{ type: "toolCall", id, name, arguments: {} }], stopReason: "toolUse", timestamp: Date.now() } });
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
    const scroller = "document.querySelector('.conversation-scroll')";
    await js(`${scroller}.scrollTop = 0`);
    await waitFor("document.querySelector('.browser-preview').getBoundingClientRect().top > window.innerHeight");
    await delay(200);
    const offscreenCaptures = captures;
    await request("move", { x: 400, y: 400 });
    await delay(400);
    const offscreen = captures - offscreenCaptures;
    assert.equal(offscreen, 0, "an offscreen card must not capture any frames");
    await waitFor("document.querySelector('.browser-preview-jump')");
    await js("document.querySelector('.browser-preview-jump').click()");
    await waitFor("!document.querySelector('.browser-preview-jump') && document.querySelector('.browser-preview').getBoundingClientRect().top < window.innerHeight");

    phase = "same tab and static preview during reasoning";
    await js("document.querySelector('.browser-preview-viewport').click()");
    await waitFor("document.querySelector('.browser-panel')");
    assert.equal(manager.state().activeTabId, tab.id);
    assert.ok(!page.isDestroyed());
    await manager.ui({ action: "hide" });
    const first = manager.state().previews[0];
    const thoughts = { type: "thinking", thinking: "Comparing the schedule with the plan" };
    send({ type: "message_update", assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
    send({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: thoughts.thinking } });
    await waitFor("document.querySelector('.browser-preview-thumbnail img')?.naturalWidth > 0 && !document.querySelector('.browser-preview-viewport') && document.querySelector('.run-activity')");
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
    assert.ok(await js(`(() => { const cards = document.querySelectorAll('.browser-preview');
      const earlier = [...document.querySelectorAll('article.assistant')].find(a => a.textContent.includes('I will verify another section.'));
      return Boolean(cards[0].compareDocumentPosition(earlier) & Node.DOCUMENT_POSITION_FOLLOWING) && Boolean(earlier.compareDocumentPosition(cards[1]) & Node.DOCUMENT_POSITION_FOLLOWING); })()`));
    await waitFor("document.querySelector('.browser-preview-viewport img')?.naturalWidth > 0");
    send({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 0 } });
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

    phase = "handoff and isolation";
    await request("move", { x: 420, y: 380 });
    const beforeHandoff = manager.state().previews.at(-1);
    await request("handoff");
    assert.equal(await manager.previewFrame(conversation.id, beforeHandoff.id, 0, true), undefined);
    await manager.ui({ action: "select-chat", conversationId: "another-chat" });
    assert.equal(await manager.previewFrame(conversation.id, second.id, 0, true), undefined);
    writeFileSync(resultPath, JSON.stringify({ passed: true, collapsed, active, large, offscreenCaptures: offscreen, savePicturesTo: temporary }));
  } catch (error) {
    exitCode = 1;
    writeFileSync(resultPath, JSON.stringify({ phase, error: error.stack }));
  } finally {
    clearTimeout(watchdog);
    await manager?.dispose().catch(() => undefined);
    if (window && !window.isDestroyed()) window.destroy();
    server?.close();
    app.exit(exitCode);
  }
});
