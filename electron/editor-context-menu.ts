import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from "electron";
import { translateUi, type InterfaceLanguage } from "../shared/interface-language.js";

export function installEditorContextMenu(window: BrowserWindow, getLanguage: () => InterfaceLanguage): void {
  const contents = window.webContents;
  contents.on("context-menu", (_event, params) => {
    if (!params.isEditable) return;
    const language = getLanguage();
    const suggestions: MenuItemConstructorOptions[] = params.dictionarySuggestions.map(suggestion => ({
      label: suggestion,
      click: () => {
        if (!contents.isDestroyed()) contents.replaceMisspelling(suggestion);
      },
    }));
    if (suggestions.length) suggestions.push({ type: "separator" });
    Menu.buildFromTemplate([
      ...suggestions,
      { role: "cut", label: translateUi("Вырезать", language), accelerator: "CmdOrCtrl+X", enabled: params.editFlags.canCut },
      { role: "copy", label: translateUi("Копировать", language), accelerator: "CmdOrCtrl+C", enabled: params.editFlags.canCopy },
      { role: "paste", label: translateUi("Вставить", language), accelerator: "CmdOrCtrl+V", enabled: params.editFlags.canPaste },
      { type: "separator" },
      { role: "selectAll", label: translateUi("Выделить всё", language), accelerator: "CmdOrCtrl+A", enabled: params.editFlags.canSelectAll },
    ]).popup({ window });
  });
}
