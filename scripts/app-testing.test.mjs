import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { AppTesting } from "../dist-electron/electron/app-testing.js";
import { planningToolAllowed } from "../dist-electron/shared/planning.js";

async function fixture(t, appRoot) {
  const root = path.resolve(process.platform === "win32" ? "C:/AI_Temp" : tmpdir());
  const dir = await mkdtemp(path.join(root, "pi-app-test-"));
  const app = new AppTesting(dir, appRoot ?? dir);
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
  const { app } = await fixture(t, appRoot);
  const launch = await app.request("chat", { action: "launch", executable });
  assert.equal(launch.mode, "background");
  assert.equal(launch.running, true);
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
  await assert.rejects(app.request("chat", { action: "click", frameId: "old", x: 1, y: 1 }), /frameId/);
  await app.disposeConversation("chat");
  assert.deepEqual(await app.request("chat", { action: "state" }), { running: false, windows: [] });
});
