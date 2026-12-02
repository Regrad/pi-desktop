import { ipcRenderer } from "electron";
import type { BackgroundAppPreview } from "../shared/app-testing.js";

window.addEventListener("DOMContentLoaded", async () => {
  const info = await ipcRenderer.invoke("desktop:background-preview-info") as {
    name: string; close: string; live: string; waiting: string; unavailable: string; ended: string;
  } | undefined;
  if (!info) return;
  const labels = info;
  const image = document.querySelector("img")!;
  const status = document.querySelector("output")!;
  const close = document.querySelector("button")!;
  let closed = false;
  let timer: ReturnType<typeof setTimeout>;
  let previousFrame: string | undefined;
  image.alt = info.name;
  status.textContent = info.waiting;
  close.textContent = info.close;
  close.onclick = () => ipcRenderer.send("desktop:close-background-preview");
  window.addEventListener("pagehide", () => {
    closed = true;
    clearTimeout(timer);
  }, { once: true });

  async function refresh() {
    const result = await ipcRenderer.invoke("desktop:background-preview-frame").catch(() => undefined) as BackgroundAppPreview | undefined;
    if (closed) return;
    const next = result?.status;
    if (result?.status === "frame" && result.data !== previousFrame) {
      image.src = "data:image/png;base64," + result.data;
      previousFrame = result.data;
      image.hidden = false;
    }
    if (next) {
      const label = next === "frame" ? labels.live : labels[next];
      if (status.textContent !== label) status.textContent = label;
    }
    if (next !== "ended") timer = setTimeout(() => { void refresh(); }, next === "unavailable" ? 3000 : 800);
  }
  await refresh();
});
