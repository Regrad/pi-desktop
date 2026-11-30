import { Check, CircleAlert, CodeXml, Copy, WrapText } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type ComponentPropsWithoutRef } from "react";
import type { ExtraProps } from "react-markdown";
import { t } from "./i18n";
import { highlightChatCode } from "./chat-code-syntax";

const languageNames: Record<string, string> = {
  bash: "Bash", c: "C", cpp: "C++", csharp: "C#", css: "CSS", diff: "Diff", go: "Go",
  html: "HTML", javascript: "JavaScript", js: "JavaScript", json: "JSON", jsx: "JSX",
  md: "Markdown", markdown: "Markdown", powershell: "PowerShell", ps1: "PowerShell",
  py: "Python", python: "Python", rs: "Rust", rust: "Rust", sh: "Shell", sql: "SQL",
  ts: "TypeScript", tsx: "TSX", typescript: "TypeScript", xml: "XML", yaml: "YAML", yml: "YAML",
};

const wrapSetting = "pi-desktop.code-wrap";
let wrapCode = false;
try { wrapCode = localStorage.getItem(wrapSetting) === "1"; } catch { /* Storage is optional. */ }
const wrapListeners = new Set<() => void>();
const subscribeWrap = (listener: () => void) => {
  wrapListeners.add(listener);
  return () => { wrapListeners.delete(listener); };
};
const readWrap = () => wrapCode;
function toggleWrap() {
  wrapCode = !wrapCode;
  try { localStorage.setItem(wrapSetting, wrapCode ? "1" : "0"); } catch { /* Keep the in-memory setting. */ }
  for (const listener of wrapListeners) listener();
}

type CodeBlockProps = ComponentPropsWithoutRef<"pre"> & ExtraProps;
export function StreamingChatCodeBlock(props: CodeBlockProps) {
  return <ChatCodeBlock {...props} streaming />;
}

export function ChatCodeBlock({ node, children, streaming = false, ...props }: CodeBlockProps & { streaming?: boolean }) {
  const pre = useRef<HTMLPreElement>(null);
  const wrap = useSyncExternalStore(subscribeWrap, readWrap, readWrap);
  const [copyState, setCopyState] = useState<"copied" | "failed">();
  const [syntax, setSyntax] = useState<{ source: string; language: string; html: string }>();

  useEffect(() => {
    if (!copyState) return;
    const timer = window.setTimeout(() => setCopyState(undefined), 1800);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  const first = node?.children[0];
  const code = first?.type === "element" && first.tagName === "code" ? first : undefined;
  const classes = code?.properties.className;
  const language = Array.isArray(classes)
    ? classes.find((value): value is string => typeof value === "string" && value.startsWith("language-"))?.slice(9)
    : undefined;
  const languageKey = language?.toLowerCase();
  const codeText = code?.children[0];
  const source = codeText?.type === "text" && code?.children.length === 1 ? codeText.value : undefined;
  useEffect(() => {
    // The raw code is already readable during streaming. Highlight finished
    // snippets only, so long or partial output never blocks the stream.
    if (streaming || !source || source.length > 64_000 || !languageKey) return;
    let cancelled = false;
    void highlightChatCode(source, languageKey).then(html => {
      if (!cancelled && html !== undefined) setSyntax({ source, language: languageKey, html });
    }).catch(() => { /* Keep rendering the source if a grammar cannot load. */ });
    return () => { cancelled = true; };
  }, [source, languageKey, streaming]);

  if (!code) return <pre {...props}>{children}</pre>;
  const html = !streaming && syntax?.source === source && syntax?.language === languageKey ? syntax?.html : undefined;
  const languageLabel = !languageKey || /^(?:text|plain|plaintext|txt)$/.test(languageKey)
    ? t("Обычный текст") : Object.hasOwn(languageNames, languageKey) ? languageNames[languageKey] : language;
  const wrapLabel = wrap ? t("Отключить перенос строк") : t("Включить перенос строк");
  const copyLabel = copyState === "copied" ? t("Код скопирован")
    : copyState === "failed" ? t("Не удалось скопировать код") : t("Копировать код");
  const CopyIcon = copyState === "copied" ? Check : copyState === "failed" ? CircleAlert : Copy;

  async function copyCode() {
    const text = source ?? pre.current?.textContent;
    if (!text) return;
    try {
      // Markdown adds one newline to the contents of a nonempty code block.
      await navigator.clipboard.writeText(text.replace(/\n$/, ""));
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  }

  return <div className={`chat-code${wrap ? " is-wrapped" : ""}`}>
    <div className="chat-code-toolbar">
      <span className="chat-code-language"><CodeXml size={15} aria-hidden="true" /><span>{languageLabel}</span></span>
      <div className="chat-code-actions">
        <button type="button" aria-pressed={wrap} aria-label={wrapLabel} title={wrapLabel}
          onClick={toggleWrap}><WrapText size={16} aria-hidden="true" /></button>
        <button type="button" data-copy-state={copyState} aria-label={copyLabel} title={copyLabel} onClick={() => void copyCode()}>
          <CopyIcon size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
    <pre {...props} ref={pre} tabIndex={0}>
      {html === undefined ? children : <code className="chat-code-syntax" dangerouslySetInnerHTML={{ __html: html }} />}
    </pre>
  </div>;
}
