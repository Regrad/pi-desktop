import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { AppTesting } from "../dist-electron/electron/app-testing.js";
import { planningToolAllowed } from "../dist-electron/shared/planning.js";

async function fixture(t) {
  const root = path.resolve(process.platform === "win32" ? "C:/AI_Temp" : tmpdir());
  const dir = await mkdtemp(path.join(root, "pi-app-test-"));
  t.after(() => {
    assert.equal(path.dirname(dir), root);
    assert.match(path.basename(dir), /^pi-app-test-/);
    return rm(dir, { recursive: true, force: true });
  });
  const host = { id: randomUUID(), name: hostname(), connected: true };
  const guest = { id: randomUUID(), name: "Separate Runner", connected: true };
  const calls = [];
  const transport = {
    appTestDevices: () => [host, guest],
    invokeAppTest: async (id, args, signal) => {
      calls.push({ id, args, signal });
      return { running: true };
    },
  };
  return { host, guest, calls, transport, app: new AppTesting(dir, async () => transport) };
}

test("background app requests stay on the selected separate runner", async t => {
  const { host, guest, calls, app } = await fixture(t);
  const owner = randomUUID();
  const settings = { deviceId: guest.id, vmName: "", presentMonPath: "C:/Tools/PresentMon.exe" };
  assert.deepEqual((await app.status()).devices, [guest]);
  await assert.rejects(app.configure({ ...settings, deviceId: host.id }), /отдельный Windows/);
  await assert.rejects(app.request(owner, { action: "launch" }), /Подключите/);
  assert.equal(calls.length, 0);
  await app.configure(settings);
  await app.request(owner, { action: "launch", executable: "C:/Apps/Test.exe", owner: "spoofed", hostName: "spoofed" });
  assert.equal(calls.length, 1, "launch has no separate viewer or fallback request");
  assert.deepEqual(calls[0].args, {
    action: "launch", executable: "C:/Apps/Test.exe", owner, hostName: hostname(), presentMonPath: settings.presentMonPath,
  });
  assert.equal(calls[0].id, guest.id);
  guest.connected = false;
  await assert.rejects(app.request(owner, { action: "click" }), /Подключите/);
  assert.equal(calls.length, 1);
});

test("Stop cancels in-flight runner requests and Plan mode permits observations", async t => {
  const { guest, transport, app } = await fixture(t);
  const owner = randomUUID();
  await app.configure({ deviceId: guest.id, vmName: "", presentMonPath: "" });
  let started;
  const announced = new Promise(resolve => { started = resolve; });
  transport.invokeAppTest = (_id, _args, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    started();
  });
  const work = app.request(owner, { action: "fps" });
  await announced;
  app.cancel(owner);
  await assert.rejects(work, { name: "AbortError" });
  assert.equal(planningToolAllowed("desktop_app", { action: "screenshot" }), true);
  assert.equal(planningToolAllowed("desktop_app", { action: "launch" }), false);
  assert.equal(planningToolAllowed("desktop_app", { action: "show" }), false);
});
