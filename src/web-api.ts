import { t, getLanguage, setLanguage } from "./i18n";
import { normalizeInterfaceLanguage } from "../shared/interface-language";
import type { PiDesktopApi, Attachment } from "../shared/types";

/** Reuses the chat UI, with a separate authenticated browser transport. */
export async function installWebApi(): Promise<boolean> {
  if (window.piDesktop) return true;
  // Browser preferences belong to this device, not the host's desktop window.
  setLanguage(localStorage.getItem("pi-interface-language"));
  if (location.protocol !== "https:") {
    document.body.textContent = t("Веб-доступ Pi Desktop работает только через HTTPS.");
    return false;
  }
  const response = await fetch("/api/session", { cache: "no-store" });
  if (!response.ok) { location.replace("/"); return false; }
  const session = await response.json() as { csrf: string };
  const listeners = new Map<string, Set<(value: unknown) => void>>();
  const uploaded = new Map<string, Attachment>();
  const events = new EventSource("/api/events");
  let opened = false, interrupted = false;
  events.onopen = () => { if (opened && interrupted) location.reload(); opened = true; };
  events.onerror = () => { interrupted = true; };
  events.onmessage = event => {
    const { channel, payload } = JSON.parse(event.data) as { channel: string; payload: unknown };
    listeners.get(channel)?.forEach(listener => listener(payload));
  };
  const rpc = async (method: string, args: unknown[] = []): Promise<unknown> => {
    if (["sendPrompt", "queuePrompt", "setGoal"].includes(method) && Array.isArray(args[2])) {
      args = [...args];
      args[2] = await Promise.all((args[2] as Attachment[]).map(async attachment => {
        if (!attachment.path.startsWith("clipboard:") || !attachment.data) return attachment;
        let saved = uploaded.get(attachment.id);
        if (!saved) {
          saved = await rpc("uploadAttachment", [{ name: attachment.name, data: attachment.data }]) as Attachment;
          if (uploaded.size > 200) uploaded.clear();
          uploaded.set(attachment.id, saved);
        }
        return { ...saved, id: attachment.id, maskFor: attachment.maskFor };
      }));
    }
    const result = await fetch("/api/rpc", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Pi-CSRF": session.csrf },
      body: JSON.stringify({ method, args }),
    });
    if (result.status === 401) { events.close(); location.replace("/"); throw new Error(t("Сессия завершена. Войдите снова.")); }
    const body = await result.json() as { result?: unknown; error?: string };
    if (!result.ok) throw new Error(body.error || t("Не удалось выполнить запрос"));
    return body.result;
  };
  const subscribe = (channel: string, listener: (value: unknown) => void) => {
    const group = listeners.get(channel) ?? new Set();
    group.add(listener); listeners.set(channel, group);
    return () => { group.delete(listener); };
  };
  const chooseAttachments = (): Promise<Attachment[]> => new Promise(resolve => {
    const input = document.createElement("input");
    input.type = "file"; input.multiple = true;
    input.oncancel = () => resolve([]);
    input.onchange = async () => {
      const files = Array.from(input.files ?? []);
      try { resolve(await Promise.all(files.map(file => upload(file)))); }
      catch (error) { alert(error instanceof Error ? error.message : String(error)); resolve([]); }
    };
    input.click();
  });
  const upload = async (file: File): Promise<Attachment> => {
    if (file.size > 8 * 1024 * 1024) throw new Error(t("Вложение должно быть не больше 8 МБ"));
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1]);
      reader.onerror = reject; reader.readAsDataURL(file);
    });
    return await rpc("uploadAttachment", [{ name: file.name, data }]) as Attachment;
  };
  window.piDesktop = new Proxy({ webClient: true }, {
    get(_target, name: string) {
      if (name === "webClient") return true;
      if (name === "bootstrap") return async () => ({ ...await rpc(name) as object, interfaceLanguage: getLanguage() });
      if (name === "setInterfaceLanguage") return async (value: unknown) => {
        const language = normalizeInterfaceLanguage(value);
        localStorage.setItem("pi-interface-language", language);
        return language;
      };
      if (name === "getGeneratedMediaUrl") return (kind: string, filename: string) => `/api/media/${kind}/${encodeURIComponent(filename)}`;
      if (name === "getDroppedFilePath") return () => "";
      if (name === "chooseAttachments") return chooseAttachments;
      if (name === "onPiEvent") return (listener: (value: unknown) => void) => subscribe("pi:event", listener);
      if (name === "onExtensionUi") return (listener: (value: unknown) => void) => subscribe("pi:extension-ui", listener);
      if (name === "onConversationChanged") return (listener: (value: unknown) => void) => subscribe("desktop:conversation-changed", listener);
      if (name === "onControlSelect") return () => () => {};
      if (name === "controlSelectionReady") return () => {};
      if (name === "showGeneratedFile") return async (kind: string, filename: string) => {
        const anchor = document.createElement("a");
        anchor.href = `/api/media/${kind}/${encodeURIComponent(filename)}`; anchor.download = filename.split("/").pop()!; anchor.click();
      };
      if (name === "showItemInFolder") return async () => { throw new Error(t("В браузере используйте скачивание файла.")); };
      if (name === "getWebAccessSettings") return async () => { throw new Error(t("Настройки доступа меняются в Pi Desktop.")); };
      return (...args: unknown[]) => rpc(name, args);
    },
  }) as PiDesktopApi;
  const controls = document.createElement("div"); controls.style.cssText = "position:fixed;top:4px;right:8px;z-index:10000;font:12px system-ui;display:flex;gap:6px;background:var(--surface,#fff);padding:4px";
  const status = document.createElement("span"); status.textContent = t("ПК Pi Desktop"); controls.append(status);
  const logout = document.createElement("button"); logout.textContent = t("Выйти");
  logout.onclick = async () => {
    const result = await fetch("/api/logout", { method: "POST", headers: { "X-Pi-CSRF": session.csrf } });
    if (!result.ok && result.status !== 401) throw new Error(t("Не удалось выполнить запрос"));
    events.close(); location.replace("/");
  };
  controls.append(logout);
  document.body.append(controls);
  return true;
}
