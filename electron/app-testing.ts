import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import type { BackgroundAppPreview, BackgroundAppProcess, BackgroundAppRun } from "../shared/app-testing.js";

type Params = Record<string, unknown>;
type Pending = { id: string; resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout };
type ProcessInventory = { type: "processes"; running: boolean; processes: BackgroundAppProcess[] };
const actions = new Set(["status", "launch", "state", "screenshot", "click", "move", "scroll", "key", "text", "stop"]);

class DesktopTestWorker {
  readonly id = randomUUID();
  launched = false;
  backgroundRun?: BackgroundAppRun;
  inventory?: ProcessInventory;
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly exited: Promise<void>;
  private pending?: Pending;
  private pendingPreview?: { id: string; resolve(result: BackgroundAppPreview): void; timer: NodeJS.Timeout };
  private closingTask?: Promise<void>;

  constructor(executable: string, onExit: () => void, onInventory: () => void) {
    this.child = spawn(executable, ["--app-testing"], { windowsHide: true });
    const output = createInterface({ input: this.child.stdout });
    output.on("line", (line) => {
      try {
        const response = JSON.parse(line) as ProcessInventory | { type?: undefined; id: string; result: unknown; error?: string };
        if (response.type === "processes") {
          this.inventory = response;
          onInventory();
        } else if (response.id === this.pending?.id) {
          this.finish(response.error ? new Error(response.error) : undefined, response.result);
        } else if (response.id === this.pendingPreview?.id) {
          this.finishPreview(response.result as BackgroundAppPreview);
        }
      } catch {
        this.finish(new Error("Некорректный ответ помощника тестирования."));
        this.child.kill();
      }
    });
    this.child.stderr.resume();
    this.child.stdin.on("error", (error) => {
      this.finish(error);
      this.finishPreview({ status: "unavailable" });
    });
    this.child.on("error", (error) => this.finish(error));
    this.exited = new Promise((resolve) => this.child.once("close", () => {
      output.close();
      this.finish(new Error("Помощник тестирования завершился."));
      this.finishPreview({ status: "ended" });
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
    if (this.closing) return Promise.reject(new Error("Тестовое приложение закрывается."));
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

  preview(thumbnail: boolean): Promise<BackgroundAppPreview> {
    if (this.closing) return Promise.resolve({ status: "ended" });
    if (this.pendingPreview) return Promise.resolve({ status: "waiting" });
    const id = randomUUID();
    return new Promise(resolve => {
      const timer = setTimeout(() => this.finishPreview({ status: "unavailable" }), 3000);
      this.pendingPreview = { id, resolve, timer };
      this.child.stdin.write(JSON.stringify({ id, preview: true, thumbnail }) + "\n");
    });
  }

  private finishPreview(result: BackgroundAppPreview) {
    const pending = this.pendingPreview;
    if (!pending) return;
    this.pendingPreview = undefined;
    clearTimeout(pending.timer);
    pending.resolve(result);
  }

  cancel() {
    if (this.pending && this.child.stdin.writable)
      this.child.stdin.write(JSON.stringify({ cancel: true, id: this.pending.id }) + "\n");
  }

  get closing() { return this.closingTask !== undefined; }

  close() {
    return this.closingTask ??= this.closeProcess();
  }

  private async closeProcess() {
    this.child.stdin.end();
    const force = setTimeout(() => this.child.kill(), 2500);
    try { await this.exited; }
    finally { clearTimeout(force); }
  }
}

export class AppTesting {
  private readonly executable: string;
  private readonly workers = new Map<string, DesktopTestWorker>();

  constructor(appRoot: string, private readonly onBackgroundRunsChanged: (runs: BackgroundAppRun[]) => void = () => {}) {
    const nativeRoot = appRoot.endsWith(".asar") ? appRoot + ".unpacked" : appRoot;
    this.executable = path.join(nativeRoot, "resources", "client-agent", "Pi Desktop Agent.exe");
  }

  backgroundRuns(): BackgroundAppRun[] {
    return [...this.workers.values()].flatMap(worker => worker.backgroundRun ? [worker.backgroundRun] : []);
  }

  async stopBackgroundRun(id: string) {
    await this.backgroundWorker(id)?.close();
  }

  previewBackgroundRun(id: string, thumbnail = false): Promise<BackgroundAppPreview> {
    return this.backgroundWorker(id)?.preview(thumbnail) ?? Promise.resolve({ status: "ended" });
  }

  private backgroundWorker(id: string) {
    return [...this.workers.values()].find(item => item.backgroundRun?.id === id);
  }

  async request(conversationId: string, params: Params): Promise<unknown> {
    const action = String(params.action);
    if (!actions.has(action)) throw new Error("Неизвестное действие тестового рабочего стола.");
    const available = process.platform === "win32" && existsSync(this.executable);
    if (action === "status") return { available, defaultMode: "background" };
    if (!available) throw new Error("Помощник локального тестирования отсутствует в этой сборке.");
    let worker = this.workers.get(conversationId);
    if (action === "launch" && worker) throw new Error("Сначала завершите приложение, запущенное в этом чате.");
    if (!worker) {
      if (action === "state" || action === "stop") return { running: false, windows: [] };
      if (action !== "launch") throw new Error("Сначала запустите приложение в этом чате.");
      if (this.workers.size >= 4) throw new Error("Остановите один из запущенных тестов.");
      worker = new DesktopTestWorker(this.executable, () => {
        if (this.workers.get(conversationId) !== worker) return;
        this.workers.delete(conversationId);
        if (worker?.backgroundRun) this.onBackgroundRunsChanged(this.backgroundRuns());
      }, () => this.updateInventory(worker!));
      this.workers.set(conversationId, worker);
    }

    try {
      const result = await worker.request(params) as {
        running?: boolean; pid?: number; mode?: string;
      };
      if (action === "launch" && result.running && !worker.closing) {
        worker.launched = true;
        if (result.mode === "background" && typeof result.pid === "number") {
          const executable = String(params.executable);
          worker.backgroundRun = {
            id: worker.id, conversationId, executable,
            processes: worker.inventory?.processes ?? [{ pid: result.pid, name: path.win32.basename(executable) }],
          };
          this.onBackgroundRunsChanged(this.backgroundRuns());
        }
        if (worker.inventory?.running === false) void worker.close();
      }
      if ((action === "stop" || action === "state" || action === "launch") && result.running === false) await worker.close();
      return result;
    } catch (error) {
      if (action === "launch") await worker.close();
      throw error;
    }
  }

  private updateInventory(worker: DesktopTestWorker) {
    const inventory = worker.inventory;
    if (!worker.launched || worker.closing || !inventory) return;
    if (!inventory.running) {
      void worker.close();
    } else if (worker.backgroundRun) {
      worker.backgroundRun = { ...worker.backgroundRun, processes: inventory.processes };
      this.onBackgroundRunsChanged(this.backgroundRuns());
    }
  }

  cancel(conversationId: string) { this.workers.get(conversationId)?.cancel(); }

  async disposeConversation(conversationId: string) {
    await this.workers.get(conversationId)?.close();
  }

  async dispose() {
    await Promise.all([...this.workers.keys()].map(id => this.disposeConversation(id)));
  }
}
