import { FileText, MessageSquarePlus, X } from "lucide-react";
import { useState } from "react";
import type { FileDiff, RunDiff } from "../shared/types";
import { t } from "./i18n";

type Line = { path: string; relativePath: string; line: number; side: "before" | "after"; code: string };
export type ReviewNote = Line & { text: string };
const lineKey = ({ path, side, line, code }: Line) => JSON.stringify([path, side, line, code]);

export function formatReviewNotes(message: string, notes: readonly ReviewNote[]): string {
  if (!notes.length) return message;
  return [message, t("Замечания пользователя к изменениям"), ...notes.map((note, index) =>
    `${index + 1}. ${note.path}:${note.line} (${t(note.side === "before" ? "до правки" : "после правки")})\n` +
    `   ${t("Строка из изменений")} ${JSON.stringify(note.code.slice(0, 500))}\n` +
    `   ${t("Замечание")} ${note.text.replace(/\n/g, "\n   ")}`,
  )].join("\n\n");
}

function fileRows(file: FileDiff) {
  return file.hunks.map(hunk => {
    let oldLine = hunk.oldStart, newLine = hunk.newStart;
    const rows = hunk.lines.map(line => {
      const added = line.startsWith("+"), removed = line.startsWith("-");
      const before = added ? undefined : oldLine++;
      const after = removed ? undefined : newLine++;
      const target: Line = { path: file.path, relativePath: file.relativePath, line: after ?? before!,
        side: removed ? "before" : "after", code: line.slice(1) };
      return { before, after, line, target, className: added ? "added" : removed ? "removed" : "context" };
    });
    return { hunk, rows };
  });
}

export function DiffReview({ diff, notes, onNotes, onClose, onComposer }: {
  diff: RunDiff; notes: ReviewNote[]; onNotes: (value: ReviewNote[]) => void; onClose: () => void; onComposer: () => void;
}) {
  const [draft, setDraft] = useState<ReviewNote>();
  const keys = new Map(notes.map(note => [lineKey(note), note]));
  return <aside className="diff-panel">
    <header className="diff-panel-title">
      <strong>{t("Изменения за прогон")}</strong>
      {notes.length > 0 && <button type="button" className="review-draft-link" onClick={onComposer}>{t("К сообщению")} · {notes.length}</button>}
      <button type="button" className="icon-button" aria-label={t("Закрыть")} onClick={onClose}><X size={17} /></button>
    </header>
    <div className="diff-panel-summary"><span>{t("Файлов: {0}", diff.files.length)}</span>
      <span className="diff-add">+{diff.additions}</span><span className="diff-remove">−{diff.deletions}</span></div>
    {diff.incomplete && <div className="diff-warning">{t("Некоторые большие или двоичные файлы изменились и не показаны.")}</div>}
    <div className="diff-files">
      {diff.files.map(file => <section className="diff-file" key={file.path}>
        <div className="diff-file-head" title={file.path}><FileText size={14} /><span>{file.relativePath}</span>
          <small className="diff-add">+{file.additions}</small><small className="diff-remove">−{file.deletions}</small></div>
        {fileRows(file).map(({ hunk, rows }) => <div className="diff-hunk" key={`${hunk.oldStart}-${hunk.newStart}`}>
          <div className="diff-hunk-header">@@ −{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@</div>
          {rows.map(({ before, after, line, target, className }) => {
            const key = lineKey(target), existing = keys.get(key), editing = draft && lineKey(draft) === key;
            const label = t(existing ? "Изменить замечание к строке {0}" : "Замечание к строке {0}", target.line);
            return <div key={`${before}-${after}`}>
              <div className={`diff-line review-line ${className}`}>
                <button type="button" className={`review-line-action${existing ? " has-note" : ""}`} aria-label={label} title={label}
                  disabled={!existing && notes.length >= 24} onClick={() => setDraft(existing ?? { ...target, text: "" })}>
                  <MessageSquarePlus size={13} />
                </button><span>{before}</span><span>{after}</span><code>{line}</code>
              </div>
              {editing && <form className="review-line-form" onSubmit={event => {
                event.preventDefault();
                const text = draft.text.trim();
                if (!text) return;
                onNotes(existing ? notes.map(note => lineKey(note) === key ? { ...target, text } : note) : [...notes, { ...target, text }]);
                setDraft(undefined);
              }}>
                <textarea autoFocus maxLength={2000} aria-label={label} value={draft.text} placeholder={t("Что нужно уточнить или исправить?")}
                  onChange={event => setDraft({ ...draft, text: event.target.value })} />
                <div><button type="button" onClick={() => setDraft(undefined)}>{t("Отмена")}</button>
                  <button type="submit" disabled={!draft.text.trim()}>{t("Сохранить замечание")}</button></div>
              </form>}
            </div>;
          })}
        </div>)}
      </section>)}
      {!diff.files.length && <div className="diff-empty">{t("Текстовые файлы не изменялись.")}</div>}
    </div>
  </aside>;
}

export function ReviewDraft({ notes, onRemove }: { notes: ReviewNote[]; onRemove: (index: number) => void }) {
  if (!notes.length) return null;
  return <div className="history-quote-list" aria-label={t("Замечания к изменениям")}>
    {notes.map((note, index) => <div className="history-quote review-draft-item" key={lineKey(note)}>
      <blockquote title={note.text}><strong>{note.relativePath}:{note.line}</strong> · {note.text}</blockquote>
      <button type="button" aria-label={t("Убрать замечание")} title={t("Убрать замечание")} onClick={() => onRemove(index)}><X size={14} /></button>
    </div>)}
  </div>;
}
