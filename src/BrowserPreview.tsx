import { ChevronRight, ExternalLink, Globe, MousePointer2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { BrowserPreviewActivity } from "../shared/browser";
import { t } from "./i18n";

const frameInterval = 136;

function actionLabel(action: string): string {
  switch (action) {
    case "open": case "navigate": case "back": case "forward": case "reload":
      return t("Открывает страницу");
    case "scroll": return t("Прокручивает страницу");
    case "type": case "fill": return t("Вводит текст");
    case "click": case "move": case "drag": case "key":
      return t("Работает со страницей");
    case "wait": return t("Ждёт загрузки страницы");
    default: return t("Просматривает страницу");
  }
}

export function BrowserPreview({ activity, expanded, onToggle, onVisibility }: {
  activity: BrowserPreviewActivity;
  expanded: boolean;
  onToggle: () => void;
  onVisibility: (id: string, visible: boolean) => void;
}) {
  const card = useRef<HTMLDivElement>(null);
  const pointer = useRef<HTMLSpanElement>(null);
  const ring = useRef<HTMLSpanElement>(null);
  const sequence = useRef(0);
  const lastClick = useRef<number | undefined>(undefined);
  const [frame, setFrame] = useState<{ url: string; ratio: number }>();
  const [visible, setVisible] = useState(false);
  const { id, conversationId, tabId, revision, suspended, panelVisible, active } = activity;
  const live = active && expanded;
  const frameUrl = frame?.url;

  useEffect(() => {
    const element = card.current;
    if (!element) return;
    let intersects = false;
    const refresh = () => setVisible(intersects && document.visibilityState === "visible");
    const observer = new IntersectionObserver(([entry]) => { intersects = entry.isIntersecting; refresh(); });
    observer.observe(element);
    document.addEventListener("visibilitychange", refresh);
    return () => { observer.disconnect(); document.removeEventListener("visibilitychange", refresh); };
  }, []);

  useEffect(() => {
    if (!active) return;
    onVisibility(id, visible);
    return () => onVisibility(id, false);
  }, [active, id, onVisibility, visible]);

  useEffect(() => () => { if (frameUrl) URL.revokeObjectURL(frameUrl); }, [frameUrl]);

  useEffect(() => {
    if (suspended) {
      sequence.current = 0;
      lastClick.current = undefined;
      setFrame(undefined);
      return;
    }
    const capture = window.piDesktop.browserPreviewFrame;
    if (!capture || !visible || (active && !expanded)) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const update = async () => {
      const start = performance.now();
      const result = await capture(conversationId, id, sequence.current, live && !panelVisible).catch(() => undefined);
      if (cancelled || !result) return;
      if (result.jpeg && result.width && result.height) {
        sequence.current = result.sequence;
        const url = URL.createObjectURL(new Blob([new Uint8Array(result.jpeg)], { type: "image/jpeg" }));
        setFrame({ url, ratio: result.width / result.height });
      }
      const cursor = pointer.current;
      if (cursor && result.pointer) {
        const { x, y, click } = result.pointer;
        cursor.hidden = false;
        cursor.style.left = `${x * 100}%`;
        cursor.style.top = `${y * 100}%`;
        if (click && click !== lastClick.current && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
          ring.current?.animate([{ transform: "scale(.45)", opacity: 1 }, { transform: "scale(1.65)", opacity: 0 }], 280);
        }
        lastClick.current = click;
      } else if (cursor) cursor.hidden = true;
      if (result.retry) timer = setTimeout(() => void update(), Math.max(16, frameInterval - (performance.now() - start)));
    };
    void update();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [conversationId, id, revision, suspended, panelVisible, visible, active, expanded, live]);

  const title = activity.title || activity.domain;
  const detail = activity.domain || t("Встроенный браузер");
  const open = () => void window.piDesktop.browserUi({ action: "show", conversationId, tabId }).catch(() => undefined);
  const ratio = frame?.ratio ?? 1.6;
  const thumbnail = !suspended && frame ? <img src={frame.url} alt="" draggable={false} /> : null;

  return (
    <div ref={card} className={`browser-preview${live ? " browser-preview-live" : ""}`}>
      {!active ? <>
        <div className="browser-preview-thumbnail">{thumbnail ?? <Globe size={18} />}</div>
        <div className="browser-preview-labels">
          <strong title={activity.summary || title}>{activity.summary || title}</strong>
          <span>{t("Встроенный браузер")} · {detail}</span>
        </div>
      </> : <>
        <div className="browser-preview-header">
          <button type="button" className="browser-preview-toggle" aria-expanded={expanded} onClick={onToggle}>
            <ChevronRight className="browser-preview-chevron" size={14} />
            <span className="browser-preview-labels">
              <strong>{suspended ? t("Браузер передан тебе") : activity.label || actionLabel(activity.action)}</strong>
              <span title={title}>{title === detail ? detail : `${detail} · ${title}`}</span>
            </span>
          </button>
          {(!expanded || suspended) && <button type="button" className="icon-button browser-preview-open" title={t("Открыть вкладку в браузере")}
            aria-label={t("Открыть вкладку в браузере")} onClick={open}><ExternalLink size={15} /></button>}
        </div>
        {expanded && !suspended && <button type="button" className="browser-preview-viewport" title={t("Открыть вкладку в браузере")}
          aria-label={t("Открыть вкладку в браузере")} onClick={open}>
          <span className="browser-preview-image" style={{ width: `${Math.min(1, ratio / 1.6) * 100}%`, height: `${Math.min(1, 1.6 / ratio) * 100}%` }}>
            {thumbnail ?? <Globe className="browser-preview-placeholder" size={23} />}
            <span className="browser-preview-pointer" ref={pointer} hidden aria-hidden="true">
              <span className="browser-preview-click" ref={ring} /><MousePointer2 size={18} />
            </span>
          </span>
        </button>}
      </>}
    </div>
  );
}
