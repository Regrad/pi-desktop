import { BrowserWindow, ipcMain, type WebContents } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AppTesting } from "./app-testing.js";

const preload = fileURLToPath(new URL("./background-preview-preload.cjs", import.meta.url));

export function registerBackgroundPreviews(
  appTesting: AppTesting,
  projectRoot: string,
  mainWindow: () => BrowserWindow | null,
  t: (key: string) => string,
) {
  const previews = new Map<WebContents, { window: BrowserWindow; id: string; name: string }>();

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
      close: t("Закрыть просмотр"),
      live: t("Кадры обновляются"),
      waiting: t("Ожидаем окно приложения…"),
      unavailable: t("Приложение не отдаёт кадр"),
      ended: t("Фоновый запуск завершён"),
    };
  });
  ipcMain.handle("desktop:background-preview-frame", event => {
    const preview = previews.get(event.sender);
    if (preview?.window.isVisible() && !preview.window.isMinimized()) return appTesting.previewBackgroundRun(preview.id);
  });
  ipcMain.on("desktop:close-background-preview", event => { previews.get(event.sender)?.window.close(); });
}
