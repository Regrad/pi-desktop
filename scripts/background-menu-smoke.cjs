// Run with Electron after building. Optionally set PI_BG_GAME_EXE to add the BlockEngeneer FPS comparison.
const { app, BrowserWindow, ipcMain } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { mkdtempSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { setTimeout: delay } = require("node:timers/promises");

const root = path.resolve(__dirname, "..");
const helper = process.env.PI_BG_HELPER_ROOT ?? root;
const gameSource = process.env.PI_BG_GAME_EXE;
const cases = (process.env.PI_BG_CASES ?? (gameSource ? "ui,closed,open,open,closed" : "ui")).split(",");
const temporary = mkdtempSync(path.join(process.env.TEMP, "pi-bg-menu-smoke-"));
app.setPath("userData", path.join(temporary, "profile"));

app.whenReady().then(async () => {
  let window, controller, viewer, phase = "startup", exitCode = 0;
  const samples = [];
  const previews = [];
  const reportPath = path.join(temporary, "result.json");
  try {
    const windowFixture = process.env.PI_BG_WINDOW_EXE ?? path.join(temporary, "PreviewFixture.exe");
    if (!process.env.PI_BG_WINDOW_EXE) {
      const compiler = path.join(process.env.SystemRoot, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
      const compile = spawnSync(compiler, ["/nologo", "/target:winexe", "/reference:System.Windows.Forms.dll", "/reference:System.Drawing.dll", `/out:${windowFixture}`,
        path.join(__dirname, "fixtures", "background-preview-window.cs")], { windowsHide: true, encoding: "utf8" });
      assert.equal(compile.status, 0, compile.error?.message ?? compile.stdout);
    }
    const electron = name => import(pathToFileURL(path.join(root, "dist-electron/electron", `${name}.js`)).href);
    const { AppTesting } = await electron("app-testing");
    const { registerBackgroundPreviews } = await electron("background-preview");
    const executable = gameSource && path.join(temporary, path.basename(gameSource));
    if (gameSource) {
      await fs.copyFile(gameSource, executable);
      await fs.copyFile(path.join(path.dirname(gameSource), "world.ini"), path.join(temporary, "world.ini"));
    }
    const history = path.join(temporary, "autotest");

    const chat = { id: "chat", title: "Background game test", status: "working", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    const state = { isStreaming: true, isCompacting: false, thinkingLevel: "medium", steeringMessages: [], followUpMessages: [] };
    const messages = [{ role: "user", content: "Check the background window", timestamp: Date.now() }];
    window = new BrowserWindow({ show: false, width: 900, height: 690,
      webPreferences: { preload: path.join(root, "dist-electron/electron/preload.cjs"), backgroundThrottling: false } });
    // Keep the Electron windows off the desktop while using the production IPC, renderer and native agent.
    window.isVisible = () => true;
    app.on("browser-window-created", (_event, created) => {
      viewer = created;
      let shown = false;
      created.show = () => { shown = true; };
      created.isVisible = () => shown && !created.isDestroyed();
    });
    const renderer = window.webContents;
    controller = new AppTesting(helper, runs => renderer.send("desktop:background-app-runs-changed", runs));
    const capture = controller.previewBackgroundRun.bind(controller);
    controller.previewBackgroundRun = async (id, thumbnail = false) => {
      const start = performance.now();
      const result = await capture(id, thumbnail);
      previews.push({ id, thumbnail, status: result.status, ms: Math.round(performance.now() - start) });
      return result;
    };
    registerBackgroundPreviews(controller, root, () => window, key => key);
    ipcMain.handle("desktop:bootstrap", () => ({ interfaceLanguage: "en", projects: [], conversations: [chat], archivedConversations: [], activeConversationId: chat.id, dataDir: temporary, sessionsDir: temporary }));
    ipcMain.handle("desktop:open-conversation", () => ({ conversation: chat, messages, state, models: [], thinkingLevels: [], commands: [], entries: [], compactions: [], queuedPrompts: [], extensionState: { extensionPaths: [], activeTools: [], tools: [], commandDiagnostics: [], shortcutDiagnostics: [], errors: [] }, extensionUi: { statuses: {}, widgets: [], headerLines: [], footerLines: [], workingVisible: true, pendingDialogs: [] } }));
    for (const [channel, reply] of [["pi:set-editor-text"], ["desktop:get-model-servers", []], ["desktop:get-notebook-limit", 12000], ["desktop:project-location-issues", []], ["desktop:browser", { tabs: [], visible: false }]]) ipcMain.handle(channel, () => reply);
    ipcMain.handle("desktop:background-app-runs", () => controller.backgroundRuns());

    await window.loadFile(path.join(root, "dist/index.html"));
    const js = script => renderer.executeJavaScript(script);
    const wait = async (read, message, timeout = 5000) => {
      const until = performance.now() + timeout;
      while (performance.now() < until) {
        const value = await read();
        if (value) return value;
        await delay(55);
      }
      throw new Error(message);
    };
    const ui = (condition, timeout) => wait(() => js(condition), `Not observed: ${condition}`, timeout);
    const menuIsOpen = "Boolean(document.querySelector('.background-app-panel:popover-open'))";
    const toggle = () => js("document.querySelector('.background-app-trigger').click()");
    await ui("document.querySelector('.run-activity') && document.body.textContent.includes('Check the background window')");
    const send = event => renderer.send("pi:event", { conversationId: chat.id, event });
    const answer = { role: "assistant", content: [{ type: "text", text: "The game is running." }], timestamp: Date.now(), stopReason: "stop" };
    send({ type: "message_end", message: answer });
    send({ type: "agent_settled", state: { ...state, isStreaming: false } });
    await ui("!document.querySelector('.run-activity') && document.querySelector('article.assistant')?.textContent.includes('The game is running.')");

    const loadGame = timeout => controller.request(chat.id, { action: "launch", executable,
      arguments: ["4217", "--autotest", String(timeout), "--view", "80", "--no-vsync", "--shot", "none", "--timeout", "75"] });

    for (const mode of cases) {
      phase = mode;
      const existing = new Set((await fs.readdir(history).catch(() => [])).filter(name => name.endsWith(".json")));
      const fixtureReport = path.join(temporary, `window-${samples.length}.csv`);
      await controller.request("window-fixture", { action: "launch", executable: windowFixture, arguments: [fixtureReport] });
      if (mode !== "ui") {
        assert.ok(executable, "Set PI_BG_GAME_EXE for FPS measurements");
        assert.equal((await loadGame(25)).mode, "background");
      }
      const game = controller.backgroundRuns().find(item => item.conversationId === chat.id);
      const run = controller.backgroundRuns().find(item => item.conversationId === "window-fixture");
      const row = `[data-background-run="${run.id}"]`;
      const thumb = `${row} .background-app-thumbnail img`;
      await ui(`document.querySelector(${JSON.stringify(row)})`);
      if (mode !== "closed") {
        await toggle();
        await ui(menuIsOpen);
        const image = `document.querySelector(${JSON.stringify(thumb)})`;
        await ui(`${image}?.naturalWidth > 100`, 22000);
        const previous = await js(`${image}.src`);
        await ui(`${image} && ${image}.src !== ${JSON.stringify(previous)}`, 12000);
        assert.ok(await js(`Math.max(${image}.naturalWidth, ${image}.naturalHeight) <= 384`));
      }
      if (mode !== "ui") {
        const file = await wait(async () => (await fs.readdir(history).catch(() => [])).find(name => name.endsWith(".json") && !existing.has(name)), "Game performance report missing", 100000);
        const finishedAt = Date.now();
        await wait(() => !controller.backgroundRuns().some(item => item.id === game.id), "Game run did not finish");
        const json = JSON.parse(await fs.readFile(path.join(history, file), "utf8"));
        const frames = previews.filter(item => item.id === run.id && item.thumbnail && item.status === "frame");
        assert.equal(json.timed_out, false);
        assert.ok(json.frames.samples > 500);
        if (mode === "closed") assert.equal(frames.length, 0);
        else assert.ok(frames.length >= 10);
        const windowRows = (await fs.readFile(fixtureReport, "utf8")).trim().split(/\r?\n/)
          .map(line => line.split(",").map(Number)).filter(([at]) => at >= finishedAt - json.dwell_s * 1000 + 1000 && at <= finishedAt);
        const capturedWindow = windowRows.length ? {
          fps: Number((1000 * windowRows.reduce((total, [, count]) => total + count, 0) / windowRows.reduce((total, [,, ms]) => total + ms, 0)).toFixed(1)),
          maxP99Ms: Math.max(...windowRows.map(([, , , p99]) => p99)),
        } : undefined;
        samples.push({ mode, version: json.version, readySeconds: json.ready_s, fps: Number((json.frames.samples / json.dwell_s).toFixed(1)),
          frameMs: json.frames, captures: frames.length, captureMaxMs: Math.max(0, ...frames.map(frame => frame.ms)), capturedWindow, file });
        if (await js(menuIsOpen)) await js("document.querySelector('.background-app-panel').hidePopover()");
        await controller.disposeConversation("window-fixture");
        continue;
      }

      phase = "menu layout and shared window capture";
      await js(`document.querySelector(${JSON.stringify(thumb)}).decode()`);
      await renderer.capturePage();
      await delay(140);
      await fs.writeFile(path.join(temporary, "menu.png"), (await renderer.capturePage()).toPNG());
      await js(`document.querySelector(${JSON.stringify(`${row} .background-app-thumbnail`)}).click()`);
      await wait(() => viewer && previews.some(item => item.id === run.id && !item.thumbnail && item.status === "frame"), "Large viewer not opened", 10000);
      const menuCaptures = previews.filter(item => item.thumbnail).length;
      await delay(1700);
      assert.equal(previews.filter(item => item.thumbnail).length, menuCaptures);
      viewer.close();
      assert.ok(controller.backgroundRuns().some(item => item.id === run.id));
      if (await js(menuIsOpen)) await js("document.querySelector('.background-app-panel').hidePopover()");
      await delay(500);
      const before = previews.length;
      await delay(850);
      assert.equal(previews.length, before, "Closing the menu stops capture");
      await controller.stopBackgroundRun(run.id);

      phase = "process without a window";
      await controller.request("console", { action: "launch", executable: path.join(process.env.SystemRoot, "System32", "PING.EXE"), arguments: ["-n", "12", "127.0.0.1"] });
      const consoleRun = controller.backgroundRuns().find(item => item.conversationId === "console");
      await ui("document.querySelector('.background-app-count')?.textContent === '1'");
      await toggle();
      await wait(() => previews.some(item => item.id === consoleRun.id && item.thumbnail && item.status === "waiting"), "No-window process was not probed");
      assert.equal(await js("Boolean(document.querySelector('.background-app-thumbnail'))"), false);
      await js("document.querySelector('.background-app-panel').hidePopover()");
      await controller.disposeConversation("console");
    }
    await fs.writeFile(reportPath, JSON.stringify({ passed: true, samples }, null, 2));
  } catch (error) {
    exitCode = 1;
    const layout = await window?.webContents.executeJavaScript(`(() => {
      const row = document.querySelector('[data-background-run]');
      const panel = document.querySelector('.background-app-panel');
      return { visibility: document.visibilityState, panel: panel?.getBoundingClientRect().toJSON(), row: row?.getBoundingClientRect().toJSON() };
    })()`).catch(() => undefined);
    const game = await controller?.request("chat", { action: "state" }).catch(() => undefined);
    await fs.writeFile(reportPath, JSON.stringify({ phase, error: error.stack, samples, previews: previews.slice(-20), layout, game }, null, 2));
  } finally {
    await controller?.dispose().catch(() => undefined);
    if (viewer && !viewer.isDestroyed()) viewer.destroy();
    if (window && !window.isDestroyed()) window.destroy();
    app.exit(exitCode);
  }
});
