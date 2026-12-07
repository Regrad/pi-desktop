import { dialog, Menu, shell, type BrowserWindow } from "electron";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { parseGeneratedLink } from "../shared/generated-links.js";
import { parseLocalFileLink } from "../shared/local-file-links.js";
import { translateUi, type InterfaceLanguage } from "../shared/interface-language.js";
import { generatedFile } from "./generated-media.js";

async function fileForLink(dataDir: string, href: string, language: InterfaceLanguage) {
  const link = typeof href === "string" ? parseLocalFileLink(href) : undefined;
  if (!link) throw new Error(translateUi("Некорректная ссылка на локальный файл.", language));
  const generated = parseGeneratedLink(link.href);
  if (generated) return generatedFile(dataDir, generated.kind, generated.filename);
  const file = await realpath(path.normalize(link.path)).catch(() => undefined);
  const info = file && /^[a-z]:[\\/]/i.test(file) ? await stat(file).catch(() => undefined) : undefined;
  if (!file || !info?.isFile()) throw new Error(translateUi("Файл не найден.", language));
  return file;
}

function canOpenFile(file: string) {
  return !/\.(?:exe|com|bat|cmd|scr|pif|cpl|msc|msi|msp|msix|msixbundle|appx|appxbundle|appref-ms|application|hta|lnk|url|website|scf|reg|ps1|vbs|vbe|js|jse|wsf|wsh|py|pyw)$/i.test(file);
}

export async function openFileLink(dataDir: string, href: string, language: InterfaceLanguage): Promise<void> {
  const file = await fileForLink(dataDir, href, language);
  if (!canOpenFile(file)) throw new Error(translateUi("Для этого типа файла используй «Показать в проводнике».", language));
  const error = await shell.openPath(file);
  if (error) throw new Error(error);
}

export function installFileLinkContextMenu(window: BrowserWindow, getDataDir: () => string, getLanguage: () => InterfaceLanguage): void {
  window.webContents.on("context-menu", (_event, params) => {
    if (params.isEditable || params.mediaType === "image") return;
    const link = parseLocalFileLink(params.linkURL);
    if (!link) return;
    const { linkURL } = params;
    const language = getLanguage();
    const run = (action: () => Promise<void>) => () => {
      void action().catch(error => {
        if (!window.isDestroyed()) void dialog.showMessageBox(window, {
          type: "error", message: error instanceof Error ? error.message : String(error),
        });
      });
    };
    Menu.buildFromTemplate([
      { label: translateUi("Открыть файл", language), enabled: canOpenFile(link.path),
        click: run(() => openFileLink(getDataDir(), linkURL, language)) },
      { label: translateUi("Показать в проводнике", language), click: run(async () => {
        shell.showItemInFolder(await fileForLink(getDataDir(), linkURL, language));
      }) },
    ]).popup({ window });
  });
}
