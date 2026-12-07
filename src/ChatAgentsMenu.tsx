import { Bot, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { sameAgentModel, type AgentModelRef, type ChatAgentView } from "../shared/chat-agents";
import type { ConversationRecord, ModelInfo } from "../shared/types";
import { t } from "./i18n";

export function useChatAgentActivities(id?: string) {
  const [state, setState] = useState<{ id?: string; activities: Record<string, ChatAgentView> }>({ activities: {} });
  useEffect(() => {
    if (!id) return;
    let active = true;
    setState({ id, activities: {} });
    const unsubscribe = window.piDesktop.onPiEvent(({ conversationId, event }) => {
      if (conversationId !== id || event.type !== "desktop_chat_agent") return;
      const activity = event.activity as ChatAgentView;
      setState(current => ({ id, activities: { ...(current.id === id ? current.activities : {}), [activity.sessionId]: activity } }));
    });
    void window.piDesktop.getChatAgentActivities(id).then(items => {
      if (active) setState(current => ({ id, activities: {
        ...Object.fromEntries(items.map(item => [item.sessionId, item])), ...(current.id === id ? current.activities : {}),
      } }));
    }).catch(() => { /* An optional activity status must not block opening the chat. */ });
    return () => { active = false; unsubscribe(); };
  }, [id]);
  return state.id === id ? state.activities : {};
}

export function ChatAgentsMenu({ conversation, models }: {
  conversation: ConversationRecord;
  models: ModelInfo[];
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [available, setAvailable] = useState<AgentModelRef[]>();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = conversation.id;
  const allowed = (conversation.agents ?? []).filter(agent => !sameAgentModel(agent, conversation));
  const candidates = models.map(model => ({ provider: model.provider, model: model.id, name: model.name ?? model.id, listed: true }));
  const options = [...candidates, ...allowed.filter(agent => !candidates.some(model => sameAgentModel(model, agent)))
    .map(agent => ({ ...agent, name: agent.model, listed: false }))]
    .filter(model => !sameAgentModel(model, conversation));
  useEffect(() => {
    if (!open) return;
    let active = true;
    setAvailable(undefined);
    void window.piDesktop.getAvailableChatAgentModels(id).then(models => {
      if (active) setAvailable(models);
    }).catch(() => {
      if (active) setAvailable([]);
    });
    return () => { active = false; };
  }, [open, id, models]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && root.current?.contains(document.activeElement)) {
        event.stopPropagation();
        setOpen(false);
        button.current?.focus();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open, id]);

  async function setAllowed({ provider, model }: AgentModelRef, allowed: boolean) {
    setBusy(true);
    setError("");
    try {
      await window.piDesktop.controlChatAgent(id, { action: "allow", provider, model, allowed });
    }
    catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  }

  return <div className="chat-agents" ref={root}>
    <button className={`notebook-toggle${open ? " is-active" : ""}`} type="button" ref={button}
      aria-label={t("Агенты")} aria-expanded={open} title={t("Агенты")}
      onClick={() => { setOpen(!open); setError(""); setAvailable(undefined); }}>
      <Bot size={16} /><span>{t("Агенты")}</span>
    </button>
    {open && <section className="chat-agents-menu" aria-label={t("Агенты")}>
      <header><b>{t("Агенты")}</b>
        <button type="button" className="icon-button" aria-label={t("Закрыть")} onClick={() => { setOpen(false); button.current?.focus(); }}><X size={15} /></button>
      </header>
      {error && <p className="chat-agents-error" role="alert">{error}</p>}
      {options.length === 0 ? <p>{t("Нет других моделей")}</p> : <div className="chat-agent-models">
        {options.length > 0 && !available && <small role="status">{t("Проверяем доступность моделей…")}</small>}
        {options.map(option => {
          const { provider, model } = option;
          const preference = allowed.find(item => sameAgentModel(item, option));
          const canAllow = option.listed && available?.some(model => sameAgentModel(model, option));
          const unavailable = !option.listed || (available && !canAllow);
          return <label className="chat-agent-model" key={JSON.stringify([provider, model])}>
            <input type="checkbox" checked={Boolean(preference)} disabled={busy || (!preference && !canAllow)}
              onChange={event => void setAllowed(option, event.target.checked)} />
            <span><b title={option.name}>{option.name}</b><small>{provider}{unavailable && ` · ${t("Недоступна")}`}</small></span>
          </label>;
        })}
      </div>}
    </section>}
  </div>;
}
