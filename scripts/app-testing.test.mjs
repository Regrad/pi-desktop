import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { AppTesting } from "../dist-electron/electron/app-testing.js";
import { planningToolAllowed } from "../dist-electron/shared/planning.js";

async function fixture(t, appRoot, onBackgroundRunsChanged) {
  const root = path.resolve(process.platform === "win32" ? "C:/AI_Temp" : tmpdir());
  const dir = await mkdtemp(path.join(root, "pi-app-test-"));
  const app = new AppTesting(dir, appRoot ?? dir, onBackgroundRunsChanged);
  t.after(async () => {
    await app.dispose();
    assert.equal(path.dirname(dir), root);
    assert.match(path.basename(dir), /^pi-app-test-/);
    await rm(dir, { recursive: true, force: true });
  });
  return { app, dir };
}

test("local app testing defaults to background and persists its optional FPS tool", async t => {
  const { app, dir } = await fixture(t);
  assert.deepEqual(await app.request("chat", { action: "status" }), {
    available: false, defaultMode: "background", fpsConfigured: false,
  });
  await assert.rejects(app.request("chat", { action: "launch" }), /отсутствует в этой сборке/);
  await assert.rejects(app.request("chat", { action: "show" }), /Неизвестное действие/);
  await assert.rejects(app.configure({ presentMonPath: "PresentMon.exe" }), /абсолютный путь/);
  const presentMonPath = "C:/Program Files/PresentMon/PresentMon.exe";
  await app.configure({ presentMonPath });
  const reopened = new AppTesting(dir, dir);
  assert.deepEqual(await reopened.status(), { available: false, presentMonPath });
});

test("Plan mode permits observations and rejects desktop actions", () => {
  assert.equal(planningToolAllowed("desktop_app", { action: "status" }), true);
  assert.equal(planningToolAllowed("desktop_app", { action: "screenshot" }), true);
  assert.equal(planningToolAllowed("desktop_app", { action: "launch", mode: "visible" }), false);
  assert.equal(planningToolAllowed("desktop_app", { action: "click" }), false);
});

const appRoot = process.env.PI_APP_TEST_APP_ROOT;
const executable = process.env.PI_PRIVATE_FIXTURE;
test("the packaged Windows helper scopes windows and frames to the chat", {
  skip: process.platform !== "win32" || !appRoot || !executable,
}, async t => {
  const updates = [];
  const { app } = await fixture(t, appRoot, runs => updates.push(runs.map(run => run.id)));
  const launch = await app.request("chat", { action: "launch", executable });
  assert.equal(launch.mode, "background");
  assert.equal(launch.running, true);
  const [run] = app.backgroundRuns();
  assert.equal(run.conversationId, "chat");
  assert.equal(run.executable, executable);
  assert.ok(run.processes.some(process => process.pid === launch.pid));
  assert.deepEqual(await app.request("another chat", { action: "state" }), { running: false, windows: [] });
  let window;
  for (let attempt = 0; attempt < 40 && !window; attempt++) {
    const state = await app.request("chat", { action: "state" });
    window = state.windows.find(item => item.title.startsWith("PiDesktopTest-"));
    if (!window) await delay(80);
  }
  assert.ok(window);
  const frame = await app.request("chat", { action: "screenshot", windowId: window.id });
  assert.equal(frame.mimeType, "image/png");
  assert.ok(frame.frameId);
  const preview = await app.previewBackgroundRun(run.id);
  assert.equal(preview.status, "frame");
  assert.ok(Buffer.from(preview.data, "base64").length > 200);
  await app.request("chat", { action: "click", frameId: frame.frameId, x: 45, y: 40 });
  let changed = false;
  for (let attempt = 0; attempt < 20 && !changed; attempt++) {
    const next = await app.previewBackgroundRun(run.id);
    changed = next.status === "frame" && next.data !== preview.data;
    if (!changed) await delay(50);
  }
  assert.ok(changed, "the preview updates and leaves the original tool frame valid for input");
  await assert.rejects(app.request("chat", { action: "click", frameId: "old", x: 1, y: 1 }), /frameId/);
  const shell = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const startCommand = (chat, mode, count) => app.request(chat, {
    action: "launch", mode, executable: shell,
    arguments: ["-NoProfile", "-NonInteractive", "-Command", `& "$env:SystemRoot\\System32\\PING.EXE" -n ${count} 127.0.0.1`],
  });
  await startCommand("other hidden chat", "background", 30);
  const visible = await startCommand("visible chat", "visible", 30);
  assert.equal(visible.mode, "visible");
  let child;
  for (let attempt = 0; attempt < 50 && !child; attempt++) {
    const other = app.backgroundRuns().find(item => item.conversationId === "other hidden chat");
    child = other?.processes.find(process => /^ping\.exe$/i.test(process.name ?? ""));
    if (!child) await delay(50);
  }
  assert.ok(child, "the native inventory includes an actual child process");
  assert.deepEqual(app.backgroundRuns().map(item => item.conversationId), ["chat", "other hidden chat"]);
  await app.stopBackgroundRun(run.id);
  assert.deepEqual(await app.previewBackgroundRun(run.id), { status: "ended" });
  assert.deepEqual(await app.request("chat", { action: "state" }), { running: false, windows: [] });
  assert.deepEqual(app.backgroundRuns().map(item => item.conversationId), ["other hidden chat"]);
  assert.equal((await app.request("visible chat", { action: "state" })).running, true);
  await startCommand("chat", "background", 3);
  const replacement = app.backgroundRuns().find(item => item.conversationId === "chat");
  assert.notEqual(replacement.id, run.id);
  await app.stopBackgroundRun(run.id);
  assert.ok(app.backgroundRuns().some(item => item.id === replacement.id));
  for (let attempt = 0; attempt < 75 && app.backgroundRuns().some(item => item.id === replacement.id); attempt++) await delay(60);
  assert.deepEqual(app.backgroundRuns().map(item => item.conversationId), ["other hidden chat"]);
  assert.ok(updates.some(ids => ids.includes(run.id)));
  assert.ok(!updates.at(-1).includes(run.id));
  await app.stopBackgroundRun(app.backgroundRuns()[0].id);
  assert.throws(() => process.kill(child.pid, 0), { code: "ESRCH" });
  assert.equal((await app.request("visible chat", { action: "state" })).running, true);
});
