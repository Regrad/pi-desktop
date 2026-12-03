import { Fragment, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { t } from "./i18n";
import { ViewedImages } from "./ViewedImages";
import { WebSearchActivity } from "./WebSearchSources";
import { parsedToolArguments, toolOutputText } from "./tool-output";
import { transcriptPartKey, type ToolActivity, type TranscriptTimelineItem } from "./chat-transcript.js";
import type { describeTranscriptFold } from "./transcript-tools.js";

export function TranscriptFold({ fold, override, onToggle, renderItem }: {
  fold: ReturnType<typeof describeTranscriptFold>;
  override: (key: string) => boolean | undefined;
  onToggle: (key: string, expanded: boolean) => void;
  renderItem: (item: TranscriptTimelineItem, published?: ReadonlySet<string>,
    answerMedia?: Record<string, unknown>[], promoted?: ReadonlyMap<string, ToolActivity>) => ReactNode;
}) {
  if (!fold.sections.length && !fold.answer) return null;
  return <div className="process-fold">
    {fold.sections.map(section => {
      if (section.kind === "browser") return <Fragment key={transcriptPartKey(section, 0)}>{renderItem(section)}</Fragment>;
      if (section.kind === "images") return <ViewedImages key={`images:${section.id}`} images={section.images} />;
      if (section.kind === "search") return <WebSearchActivity key={`search:${section.calls[0].id}`} calls={section.calls.map(tool => ({
        ...tool, args: parsedToolArguments(tool.args), output: tool.result === undefined ? "" : toolOutputText(tool.result),
      }))} />;
      const { calls, errors, thinking, key } = section;
      const renderWork = () => section.items.map((item, index) => <Fragment key={transcriptPartKey(item, index)}>
        {renderItem(item, fold.published.toolIds, undefined, fold.searches)}
      </Fragment>);
      if (section.active) return <Fragment key={key}>{renderWork()}</Fragment>;
      const expanded = override(key) ?? false;
      const label = thinking && calls ? t("Размышления и инструменты")
        : thinking ? t("Размышления") : calls ? t("Инструменты") : t("Ход работы");
      const summary = [label];
      if (calls) summary.push(t("вызовов: {0}", calls));
      if (errors) summary.push(t("с ошибками: {0}", errors));
      return <Fragment key={key}>
        <button type="button" className={`process-fold-head${expanded ? " open" : ""}`} aria-expanded={expanded}
          onClick={() => onToggle(key, !expanded)}>
          <ChevronRight size={14} />
          <span>{summary.join(" · ")}</span>
        </button>
        {expanded && <div className="process-fold-body">{renderWork()}</div>}
      </Fragment>;
    })}
    {fold.answer && renderItem(fold.answer, undefined, fold.published.parts)}
  </div>;
}
