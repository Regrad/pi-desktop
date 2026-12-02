import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";
import { atomicStateWrite } from "./atomic-state.js";
import type { AppTestDevice, AppTestSettings, AppTestStatus } from "../shared/app-testing.js";

type Params = Record<string, unknown>;
type Transport = {
  appTestDevices(): AppTestDevice[];
  invokeAppTest(id: string, params: Params, signal: AbortSignal): Promise<unknown>;
};

const defaults: AppTestSettings = { deviceId: "", vmName: "", presentMonPath: "" };
const shortHost = (name: string) => name.split(".")[0].toLowerCase();
const runnerId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const actions = new Set(["status", "launch", "state", "focus", "screenshot", "click", "move", "scroll", "key", "text", "fps", "stop", "show"]);

export class AppTesting {
  private readonly file: string;
  private readonly requests = new Map<string, Set<AbortController>>();
  private viewer?: ChildProcess;

  constructor(dataDir: string, private readonly transport: () => Promise<Transport>) {
    this.file = path.join(dataDir, "app-testing.json");
  }

  private get viewerPath() {
    return path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "vmconnect.exe");
  }

  private devices(transport: Transport) {
    return transport.appTestDevices().filter(device => shortHost(device.name) !== shortHost(hostname()));
  }

  private async settings(): Promise<AppTestSettings> {
    try { return { ...defaults, ...JSON.parse(await readFile(this.file, "utf8")) }; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ...defaults };
      throw new Error("Не удалось прочитать настройки тестового компьютера.");
    }
  }

  async status(): Promise<AppTestStatus> {
    const transport = await this.transport();
    return { ...await this.settings(), devices: this.devices(transport), viewerAvailable: existsSync(this.viewerPath) };
  }

  async configure(input: AppTestSettings): Promise<AppTestStatus> {
    if (!input || typeof input.deviceId !== "string" || (input.deviceId && !runnerId.test(input.deviceId)) ||
        typeof input.vmName !== "string" || input.vmName.length > 128 || /^[\s/-]|[\x00-\x1f"<>|:]/.test(input.vmName) ||
        typeof input.presentMonPath !== "string" || input.presentMonPath.length > 1024 ||
        (input.presentMonPath && !/^[a-z]:[\\/].*\.exe$/i.test(input.presentMonPath))) {
      throw new Error("Проверьте тестовый компьютер, имя виртуальной машины и путь к PresentMon.");
    }
    const transport = await this.transport();
    if (input.deviceId && !this.devices(transport).some(device => device.id === input.deviceId))
      throw new Error("Подключите отдельный Windows-компьютер или виртуальную машину.");
    await atomicStateWrite(this.file, JSON.stringify({
      deviceId: input.deviceId, vmName: input.vmName, presentMonPath: input.presentMonPath,
    }, null, 2) + "\n");
    return this.status();
  }

  private async show(vmName: string): Promise<void> {
    if (!vmName || !existsSync(this.viewerPath)) throw new Error("Для просмотра укажите имя локальной виртуальной машины Hyper-V в настройках.");
    if (this.viewer) return;
    await new Promise<void>((resolve, reject) => {
      const child = spawn(this.viewerPath, ["localhost", vmName], { detached: true, stdio: "ignore" });
      this.viewer = child;
      child.once("spawn", () => { child.unref(); resolve(); });
      child.once("error", reject);
      child.once("close", () => { if (this.viewer === child) this.viewer = undefined; });
    });
  }

  async request(conversationId: string, params: Params): Promise<unknown> {
    const action = String(params.action);
    if (!actions.has(action)) throw new Error("Неизвестное действие тестового компьютера.");
    const controller = new AbortController();
    const active = this.requests.get(conversationId) ?? new Set();
    active.add(controller);
    this.requests.set(conversationId, active);
    try {
      const transport = await this.transport(), settings = await this.settings();
      controller.signal.throwIfAborted();
      const device = this.devices(transport).find(item => item.id === settings.deviceId);
      if (action === "status") return {
        configured: Boolean(device), connected: Boolean(device?.connected), runner: device?.name,
        viewerAvailable: Boolean(device && settings.vmName && existsSync(this.viewerPath)),
        fpsConfigured: Boolean(settings.presentMonPath),
      };
      if (!device?.connected) throw new Error("Подключите тестовый компьютер в «Настройки → Фоновые тесты приложений».");
      const args = { ...params, owner: conversationId, hostName: hostname(), presentMonPath: settings.presentMonPath };
      if (action !== "show") return await transport.invokeAppTest(device.id, args, controller.signal);
      const state = await transport.invokeAppTest(device.id, { ...args, action: "state" }, controller.signal) as { running?: boolean };
      controller.signal.throwIfAborted();
      if (!state?.running) throw new Error("Сначала запустите приложение в этом чате.");
      await this.show(settings.vmName);
      return { viewerRequested: true, runner: device.name };
    } finally {
      active.delete(controller);
      if (!active.size) this.requests.delete(conversationId);
    }
  }

  cancel(conversationId: string): void {
    for (const controller of this.requests.get(conversationId) ?? []) controller.abort();
  }
}
