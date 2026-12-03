import { BrowserWindow, ipcMain, nativeImage, type WebContents } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AppTesting } from "./app-testing.js";
import type { BackgroundAppPreview } from "../shared/app-testing.js";

const preload = fileURLToPath(new URL("./background-preview-preload.cjs", import.meta.url));
const thumbnailIntervalMs = 550;

type PreviewWindow = { window: BrowserWindow; id: string; name: string; latest?: BackgroundAppPreview; thumbnail?: BackgroundAppPreview };

export function registerBackgroundPreviews(
  appTesting: AppTesting,
  projectRoot: string,
  mainWindow: () => BrowserWindow | null,
  t: (key: string) => string,
) {
  const previews = new Map<WebContents, PreviewWindow>();
  let capturingThumbnail = false;
  let nextThumbnailAt = 0;

  ipcMain.handle("desktop:show-background-app", async (event, id: string) => {
    if (event.sender !== mainWindow()?.webContents) throw new Error(t("Не удалось открыть просмотр."));
    const existing = [...previews.values()].find(preview => preview.id === id);
    if (existing) {
      if (existing.window.isMinimized()) existing.window.restore();
      existing.window.focus();
      return;
    }
    const run = appTesting.backgroundRuns().find(run => run.id === id);
    if (!run) throw new Error(t("Фоновый запуск завершён"));
    const name = path.win32.basename(run.executable);
    const title = `${name} · ${t("Просмотр скрытого окна")}`;
    const window = new BrowserWindow({
      width: 850, height: 650, minWidth: 350, minHeight: 240, title, show: false,
      backgroundColor: "#292d2b",
      webPreferences: { preload, contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    const contents = window.webContents;
    previews.set(contents, { window, id, name });
    window.removeMenu();
    window.on("page-title-updated", event => event.preventDefault());
    window.once("ready-to-show", () => window.show());
    window.once("closed", () => { previews.delete(contents); });
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", event => event.preventDefault());
    try { await window.loadFile(path.join(projectRoot, "resources", "background-preview.html")); }
    catch (error) {
      if (!window.isDestroyed()) window.destroy();
      throw error;
    }
  });

  ipcMain.handle("desktop:background-preview-info", event => {
    const preview = previews.get(event.sender);
    if (!preview) return;
    return {
      name: preview.name,
      waiting: t("Ожидаем окно приложения…"),
      unavailable: t("Приложение не отдаёт кадр"),
      ended: t("Фоновый запуск завершён"),
    };
  });
  ipcMain.handle("desktop:background-preview-frame", async event => {
    const preview = previews.get(event.sender);
    if (!preview?.window.isVisible() || preview.window.isMinimized()) return;
    const result = await appTesting.previewBackgroundRun(preview.id);
    if (result.status !== "frame" || preview.latest?.status !== "frame" || preview.latest.data !== result.data) {
      preview.latest = result;
      preview.thumbnail = undefined;
    }
    return result;
  });
  ipcMain.handle("desktop:background-app-thumbnail", async (event, id: string) => {
    const window = mainWindow();
    if (!window || event.sender !== window.webContents || !window.isVisible() || window.isMinimized()) return;
    const viewer = [...previews.values()].find(item => item.id === id && item.window.isVisible() && !item.window.isMinimized());
    if (viewer) {
      // The large viewer already captures this window. Downscale its last frame only on demand.
      const latest = viewer.latest;
      if (latest?.status !== "frame") return latest;
      if (!viewer.thumbnail) {
        const image = nativeImage.createFromBuffer(Buffer.from(latest.data, "base64"));
        const { width, height } = image.getSize();
        if (!width || !height) return;
        const scale = Math.min(1, 384 / Math.max(width, height));
        const thumbnail = scale < 1 ? image.resize({ width: Math.max(1, Math.round(width * scale)), quality: "good" }) : image;
        viewer.thumbnail = { status: "frame", data: thumbnail.toPNG().toString("base64") };
      }
      return viewer.thumbnail;
    }
    if (capturingThumbnail || performance.now() < nextThumbnailAt) return;
    capturingThumbnail = true;
    try { return await appTesting.previewBackgroundRun(id, true); }
    finally {
      capturingThumbnail = false;
      nextThumbnailAt = performance.now() + thumbnailIntervalMs;
    }
  });
}
