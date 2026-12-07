import { useState, type ReactNode } from "react";
import { defaultUrlTransform } from "react-markdown";
import { generatedLinkLabel, parseGeneratedLink } from "../shared/generated-links";
import { parseLocalFileLink } from "../shared/local-file-links";
import { t } from "./i18n";

export function markdownMediaUrl(value: string, key: string): string {
  return (key === "href" ? parseLocalFileLink(value)?.href : undefined) ?? defaultUrlTransform(value);
}

export function MediaLink({ href, children, title, className }: { href?: string; children?: ReactNode; title?: string; className?: string }) {
  const [error, setError] = useState("");
  const file = href ? parseLocalFileLink(href) : undefined;
  if (!file) return <a href={href} title={title} className={className} target="_blank" rel="noreferrer">{children}</a>;
  const generated = parseGeneratedLink(file.href);
  if (window.piDesktop.webClient && !generated)
    return <span className={className} title={t("Локальный файл доступен в Pi Desktop.")}>{children}</span>;
  const text = typeof children === "string" ? children : Array.isArray(children) && children.every(item => typeof item === "string") ? children.join("") : undefined;
  const open = async () => {
    setError("");
    try {
      if (window.piDesktop.webClient && generated) await window.piDesktop.showGeneratedFile(generated.kind, generated.filename);
      else await window.piDesktop.openFileLink(file.href);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };
  return <><a href={file.href} title={generated?.filename ?? title ?? file.path} className={className}
    style={{ overflowWrap: "anywhere" }} onClick={event => { event.preventDefault(); void open(); }}
    onContextMenu={event => event.stopPropagation()}>{text === undefined ? children : generatedLinkLabel(file.href, text)}</a>
    {error && <span role="alert"> — {error}</span>}</>;
}
