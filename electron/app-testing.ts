import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { atomicStateWrite } from "./atomic-state.js";
import type { AppTestSettings, AppTestStatus } from "../shared/app-testing.js";

type Params = Record<string, unknown>;
type Pending = { id: string; resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout };
const actions = new Set(["status", "launch", "state", "screenshot", "click", "move", "scroll", "key", "text", "stop", "fps"]);

class DesktopTestWorker {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly exited: Promise<void>;
  private pending?: Pending;

  constructor(executable: string, onExit: () => void) {
    this.child = spawn(executable, ["--app-testing"], { windowsHide: true });
    const output = createInterface({ input: this.child.stdout });
    output.on("line", (line) => {
      try {
        const response = JSON.parse(line) as { id: string; result: unknown; error?: string };
        if (response.id === this.pending?.id) this.finish(response.error ? new Error(response.error) : undefined, response.result);
      } catch {
        this.finish(new Error("Некорректный ответ помощника тестирования."));
        this.child.kill();
      }
    });
    this.child.stderr.resume();
    this.child.stdin.on("error", (error) => this.finish(error));
    this.child.on("error", (error) => this.finish(error));
    this.exited = new Promise((resolve) => this.child.once("close", () => {
      output.close();
      this.finish(new Error("Помощник тестирования завершился."));
      onExit();
      resolve();
    }));
  }

  private finish(error?: Error, value?: unknown) {
    const next = this.pending;
    if (!next) return;
    this.pending = undefined;
    clearTimeout(next.timer);
    if (error) next.reject(error);
    else next.resolve(value);
  }

  request(params: Params): Promise<unknown> {
    if (this.pending) return Promise.reject(new Error("Дождитесь предыдущего действия с тестовым приложением."));
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.finish(new Error("Действие заняло слишком много времени. Тестовый процесс остановлен."));
        this.child.kill();
      }, 24_000);
      this.pending = { id, timer, resolve, reject };
      this.child.stdin.write(JSON.stringify({ id, args: params }) + "\n");
    });
  }

  cancel() {
    if (this.pending && this.child.stdin.writable)
      this.child.stdin.write(JSON.stringify({ cancel: true, id: this.pending.id }) + "\n");
  }

  async close() {
    this.child.stdin.end();
    const force = setTimeout(() => this.child.kill(), 2500);
    try { await this.exited; }
    finally { clearTimeout(force); }
  }
}

export class AppTesting {
  private readonly file: string;
  private readonly executable: string;
  private readonly workers = new Map<string, DesktopTestWorker>();

  constructor(dataDir: string, appRoot: string) {
    this.file = path.join(dataDir, "local-app-testing.json");
    const nativeRoot = appRoot.endsWith(".asar") ? appRoot + ".unpacked" : appRoot;
    this.executable = path.join(nativeRoot, "resources", "client-agent", "Pi Desktop Agent.exe");
  }

  async status(): Promise<AppTestStatus> {
    const settings = await readFile(this.file, "utf8").then(text => JSON.parse(text) as AppTestSettings,
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return { presentMonPath: "" };
      });
    return { presentMonPath: settings.presentMonPath ?? "", available: process.platform === "win32" && existsSync(this.executable) };
  }

  async configure(input: AppTestSettings): Promise<AppTestStatus> {
    if (!input || typeof input.presentMonPath !== "string" || input.presentMonPath.length > 1024 ||
        (input.presentMonPath && !/^[a-z]:[\\/].*\.exe$/i.test(input.presentMonPath)))
      throw new Error("Укажите абсолютный путь к PresentMon.exe.");
    await atomicStateWrite(this.file, JSON.stringify({ presentMonPath: input.presentMonPath }, null, 2) + "\n");
    return this.status();
  }

  async request(conversationId: string, params: Params): Promise<unknown> {
    const action = String(params.action);
    if (!actions.has(action)) throw new Error("Неизвестное действие тестового рабочего стола.");
    const status = await this.status();
    if (action === "status") return { available: status.available, defaultMode: "background", fpsConfigured: Boolean(status.presentMonPath) };
    if (!status.available) throw new Error("Помощник локального тестирования отсутствует в этой сборке.");
    let worker = this.workers.get(conversationId);
    if (!worker) {
      if (action === "state" || action === "stop") return { running: false, windows: [] };
      if (action !== "launch") throw new Error("Сначала запустите приложение в этом чате.");
      if (this.workers.size >= 4) throw new Error("Остановите один из запущенных тестов.");
      worker = new DesktopTestWorker(this.executable, () => {
        if (this.workers.get(conversationId) === worker) this.workers.delete(conversationId);
      });
      this.workers.set(conversationId, worker);
    }
    const result = await worker.request({ ...params, presentMonPath: status.presentMonPath }) as { running?: boolean };
    if ((action === "stop" || action === "state" || action === "launch") && result.running === false) await this.disposeConversation(conversationId);
    return result;
  }

  cancel(conversationId: string) { this.workers.get(conversationId)?.cancel(); }

  async disposeConversation(conversationId: string) {
    const worker = this.workers.get(conversationId);
    this.workers.delete(conversationId);
    await worker?.close();
  }

  async dispose() {
    await Promise.all([...this.workers.keys()].map(id => this.disposeConversation(id)));
  }
}
