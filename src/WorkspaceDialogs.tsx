import { FileSearch, FileText, GitBranch, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ConversationRecord, ProjectRecord } from "../shared/types";
import type { WorkspaceFile, WorkspaceFilePreview } from "../shared/workspace-tools";
import { t } from "./i18n";

export function WorkspaceFileDialog({ conversationId, initialQuery, pickOnly, onFile, onClose }: {
  conversationId: string; initialQuery: string; pickOnly: boolean; onFile: (file: WorkspaceFile) => void; onClose: () => void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<WorkspaceFile[]>([]);
  const [active, setActive] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<{ file: WorkspaceFile; result?: WorkspaceFilePreview; error?: string }>();
  const previewSequence = useRef(0);
  useEffect(() => {
    let stale = false;
    setLoading(true);
    setError("");
    setActive(0);
    const timer = window.setTimeout(() => {
      void window.piDesktop.searchWorkspaceFiles(conversationId, query).then(files => {
        if (!stale) setResults(files);
      }).catch(cause => { if (!stale) { setResults([]); setError(String(cause)); } })
        .finally(() => { if (!stale) setLoading(false); });
    }, 110);
    return () => { stale = true; window.clearTimeout(timer); };
  }, [conversationId, query]);
  useEffect(() => {
    document.getElementById(`workspace-file-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active]);
  function choose(file: WorkspaceFile) {
    if (pickOnly) { onFile(file); return; }
    const sequence = ++previewSequence.current;
    setPreview({ file });
    void window.piDesktop.previewWorkspaceFile(conversationId, file.path).then(result => {
      if (previewSequence.current === sequence) setPreview({ file, result });
    }).catch(cause => {
      if (previewSequence.current === sequence) setPreview({ file, error: String(cause) });
    });
  }
  return <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="modal-card workspace-file-dialog" role="dialog" aria-modal="true" aria-labelledby="workspace-file-title" onKeyDown={event => {
      if (event.key === "Escape") { event.stopPropagation(); onClose(); }
    }}>
      <header><FileSearch size={18} /><strong id="workspace-file-title">{t(pickOnly ? "Добавить файл проекта" : "Найти файл проекта")}</strong>
        <button type="button" className="icon-button" aria-label={t("Закрыть")} onClick={onClose}><X size={17} /></button></header>
      <input autoFocus maxLength={240} className="workspace-file-query" type="search" placeholder={t("Имя или путь файла")} aria-label={t("Имя или путь файла")}
        value={query} onChange={event => { setLoading(true); setQuery(event.target.value); }} onKeyDown={event => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setActive(index => Math.min(Math.max(index + (event.key === "ArrowDown" ? 1 : -1), 0), Math.max(results.length - 1, 0)));
          } else if (event.key === "Enter" && !loading && results[active]) {
            event.preventDefault(); choose(results[active]);
          }
        }} />
      <div className={`workspace-file-content${preview ? " has-preview" : ""}`}>
        <div className="workspace-file-results" aria-busy={loading}>
          {loading && !results.length && <p role="status">{t("Поиск файлов…")}</p>}
          {error && <p role="alert">{error}</p>}
          {!loading && !error && !results.length && <p>{t("Файлы не найдены")}</p>}
          {results.map((file, index) => <button type="button" key={file.path} id={`workspace-file-${index}`} disabled={loading}
            className={index === active ? "is-current" : ""} onFocus={() => setActive(index)} onClick={() => choose(file)} title={file.path}>
            <FileText size={15} /><span>{file.relativePath}</span>
          </button>)}
        </div>
        {preview && <div className="workspace-file-preview">
          <header><strong title={preview.file.path}>{preview.file.relativePath}</strong>
            <button type="button" onClick={() => onFile(preview.file)}>{t("Добавить в сообщение")}</button></header>
          {preview.error ? <p role="alert">{preview.error}</p>
            : !preview.result ? <p role="status">{t("Файл загружается…")}</p>
            : preview.result.kind === "text" ? <><pre tabIndex={0}>{preview.result.content}</pre>
              {preview.result.truncated && <p>{t("Показано начало файла.")}</p>}</>
            : preview.result.kind === "image" ? <img src={preview.result.src} alt={preview.file.relativePath} />
            : <p>{t("Предпросмотр этого файла недоступен")}</p>}
        </div>}
      </div>
    </section>
  </div>;
}

export function WorktreeDialog({ project, onCreated, onClose }: {
  project: ProjectRecord; onCreated: (conversation: ConversationRecord) => void; onClose: () => void;
}) {
  const [branches, setBranches] = useState<string[]>();
  const [branch, setBranch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let stale = false;
    void window.piDesktop.getWorktreeOptions(project.id).then(options => {
      if (stale) return;
      setBranches(options.branches);
      setBranch(options.currentBranch && options.branches.includes(options.currentBranch) ? options.currentBranch : options.branches[0] ?? "");
    }).catch(() => { if (!stale) { setBranches([]); setError(t("Не удалось прочитать ветки Git в этом проекте.")); } });
    return () => { stale = true; };
  }, [project.id]);
  return <div className="modal-backdrop" onMouseDown={event => { if (!busy && event.target === event.currentTarget) onClose(); }}>
    <form className="modal-card worktree-dialog" role="dialog" aria-modal="true" aria-labelledby="worktree-title"
      onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); if (!busy) onClose(); } }}
      onSubmit={async event => {
        event.preventDefault();
        if (!branch || busy) return;
        setBusy(true); setError("");
        try { onCreated(await window.piDesktop.createWorktreeConversation(project.id, branch)); }
        catch (cause) { setError(String(cause)); setBusy(false); }
      }}>
      <header><GitBranch size={19} /><strong id="worktree-title">{t("Новый чат в рабочей копии")}</strong>
        <button type="button" className="icon-button" aria-label={t("Закрыть")} disabled={busy} onClick={onClose}><X size={17} /></button></header>
      <p>{t("Проект «{0}» получит отдельную рабочую папку на основе выбранной ветки.", project.name)}</p>
      <label>{t("Исходная ветка Git")}<select autoFocus value={branch} disabled={busy || !branches?.length} onChange={event => setBranch(event.target.value)}>
        {!branches?.length && <option value="">{t(branches ? "Нет локальных веток" : "Читаю ветки…")}</option>}
        {branches?.map(name => <option key={name} value={name}>{name}</option>)}
      </select></label>
      {error && <p role="alert">{error}</p>}
      <footer><button type="button" disabled={busy} onClick={onClose}>{t("Отмена")}</button>
        <button type="submit" disabled={busy || !branch}>{t(busy ? "Создаю рабочую копию…" : "Создать чат")}</button></footer>
    </form>
  </div>;
}
