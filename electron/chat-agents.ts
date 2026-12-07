import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chatAgentRole, chatAgentRoles, chatAgentRoster, chatAgentWorkAllowed, isAgentSessionId, isChatAgentRole, sameAgentModel, type AgentModelRef, type ChatAgentActivity, type ChatAgentCompletion, type ChatAgentControl, type ChatAgentPreference, type ChatAgentRole, type ChatAgentView } from "../shared/chat-agents.js";
import type { ConversationRecord, JsonObject, LiveToolActivity, ModelInfo } from "../shared/types.js";
import type { ChatHistoryPage, ChatHistoryRequest } from "../shared/chat-history.js";
import { applyAssistantMessageDelta } from "../shared/live-message.js";
import type { DataStore } from "./data-store.js";
import { PiRpcProcess } from "./pi-rpc-process.js";
import { readChatHistory } from "./session-read.js";

type ConnectedAgent = ChatAgentPreference & { sessionId: string };
type AgentJob = {
  conversationId: string;
  model: AgentModelRef;
  parentRun?: string;
  activity: ChatAgentActivity;
  rpc?: PiRpcProcess;
  started?: boolean;
  finalText?: string;
  finalError?: string;
  liveMessage?: JsonObject;
  liveTools: Record<string, LiveToolActivity>;
  liveTimer?: ReturnType<typeof setTimeout>;
  historyVersion: number;
  waiters: number;
  done: Promise<void>;
  resolve: () => void;
};

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.flatMap(block => block?.type === "text" && typeof block.text === "string" ? [block.text] : []).join("\n");
}

function modelRef(value: JsonObject): AgentModelRef {
  const { provider, model } = value;
  if (typeof provider !== "string" || !provider || provider.length > 255 || typeof model !== "string" || !model || model.length > 512)
    throw new Error("Укажите провайдера и модель агента.");
  return { provider, model };
}

export class ChatAgents {
  private readonly jobs = new Map<string, AgentJob>();

  constructor(
    private readonly store: DataStore,
    private readonly appRoot: string,
    private readonly update: (id: string, changes: Partial<ConversationRecord>) => Promise<ConversationRecord>,
    private readonly models: (id: string) => ModelInfo[] | undefined,
    private readonly publish: (id: string, activity?: ChatAgentView, mutation?: unknown) => void,
    private readonly completed?: (id: string, notification: ChatAgentCompletion, parentRun?: string) => void,
  ) {}

  private connected(conversation: ConversationRecord, id: unknown): ConnectedAgent {
    const preference = conversation.agents?.find(item => item.sessionId === id);
    if (!isAgentSessionId(id) || !preference || conversation.archived || sameAgentModel(preference, conversation))
      throw new Error("Агент не подключён к этому чату.");
    return { ...preference, sessionId: id };
  }

  private async configuredModels(id: string) {
    return this.models(id) ?? (await this.store.getAgentConfiguration()).models;
  }

  async availableModels(id: string): Promise<AgentModelRef[]> {
    const conversation = this.store.getConversation(id);
    const models = (await this.configuredModels(id)).map(({ provider, id: model }) => ({ provider, model }));
    return this.store.availableChatAgentModels(models.filter(model => !sameAgentModel(model, conversation)));
  }

  private async requireAvailableModel(id: string, ref: AgentModelRef, previous: ChatAgentPreference[] | undefined) {
    if (!(await this.configuredModels(id)).some(model => model.provider === ref.provider && model.id === ref.model)
      || !(await this.store.availableChatAgentModels([ref])).length)
      throw new Error("Модель агента недоступна.");
    const latest = this.store.getConversation(id);
    if (latest.agents !== previous || latest.archived || sameAgentModel(ref, latest))
      throw new Error("Настройки агентов изменились. Повторите действие.");
    return latest;
  }

  private async connect(id: string, ref: AgentModelRef, role: ChatAgentRole) {
    const conversation = this.store.getConversation(id);
    if (conversation.archived) throw new Error("Чат архивирован.");
    if (sameAgentModel(ref, conversation)) throw new Error("Выберите модель, отличную от основной.");
    const previous = conversation.agents;
    const current = previous?.find(item => sameAgentModel(item, ref));
    if (!previous || !current) throw new Error("Сначала отметьте модель в списке агентов этого чата.");
    if (current.sessionId) return;
    const latest = await this.requireAvailableModel(id, ref, previous);
    const sessionId = randomUUID();
    await this.update(id, {
      agents: previous.map(item => item === current ? { ...ref, sessionId } : item),
      agentRoles: [...(latest.agentRoles ?? []).filter(item => !sameAgentModel(item, ref)), { ...ref, role }],
    });
  }

  async control(id: string, command: ChatAgentControl): Promise<void> {
    if (!command || typeof command !== "object") throw new Error("Неверная команда агента.");
    if (command.action === "stop") {
      const agent = this.connected(this.store.getConversation(id), command.sessionId);
      const job = this.jobs.get(agent.sessionId);
      if (job?.conversationId === id) await this.stop(job);
      return;
    }
    const conversation = this.store.getConversation(id);
    if (conversation.archived) throw new Error("Чат архивирован.");
    const ref = modelRef(command as unknown as JsonObject);
    const previous = conversation.agents;
    const allowed = previous ?? [];
    const current = allowed.find(item => sameAgentModel(item, ref));
    let next: ChatAgentPreference[];
    let detach: string | undefined;
    if (command.action === "allow" && command.allowed === false) {
      if (!current) return;
      detach = current.sessionId;
      next = allowed.filter(item => !sameAgentModel(item, ref));
    } else if (command.action === "disconnect") {
      if (!current?.sessionId) return;
      detach = current.sessionId;
      next = allowed.map(item => sameAgentModel(item, ref) ? ref : item);
    } else if (command.action === "allow" && command.allowed === true) {
      if (sameAgentModel(ref, conversation)) throw new Error("Выберите модель, отличную от основной.");
      if (current) return;
      await this.requireAvailableModel(id, ref, previous);
      next = [...allowed, ref];
    } else throw new Error("Неверная команда агента.");
    // update() publishes and persists the new permission. Stop existing work immediately.
    const save = this.update(id, { agents: next });
    const job = detach ? this.jobs.get(detach) : undefined;
    if (detach && job?.conversationId === id) this.jobs.delete(detach);
    await Promise.all([save, job?.conversationId === id ? this.stop(job) : undefined]);
  }

  activities(id: string): ChatAgentView[] {
    return this.connectedActivities(id).map(activity => {
      const job = this.jobs.get(activity.sessionId);
      return job ? this.view(job) : activity;
    });
  }

  private connectedActivities(id: string): ChatAgentActivity[] {
    const conversation = this.store.getConversation(id);
    return (conversation.agents ?? []).flatMap(agent => {
      if (!isAgentSessionId(agent.sessionId) || sameAgentModel(agent, conversation)) return [];
      const activity = this.jobs.get(agent.sessionId)?.activity;
      return [activity ? { ...activity } : { sessionId: agent.sessionId, status: "idle" as const }];
    });
  }

  async history(id: string, sessionId: string, request?: ChatHistoryRequest): Promise<ChatHistoryPage> {
    if (request !== undefined && (!request || !["before", "after", "at"].includes(request.direction)
      || typeof request.id !== "string" || !request.id || request.id.length > 128))
      throw new Error("Некорректная позиция в истории чата.");
    const conversation = this.store.getConversation(id);
    const agent = this.connected(conversation, sessionId);
    const folder = this.sessionDir(conversation, agent);
    const files = await readdir(folder).catch(error => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const file = files.find(name => name.endsWith(`_${sessionId}.jsonl`));
    if (!file) return { rows: [], total: 0, marks: [] };
    const cwd = await this.store.getConversationWorkingDirectory(conversation);
    const page = await readChatHistory(path.join(folder, file), cwd, folder, request);
    this.connected(this.store.getConversation(id), sessionId);
    return page;
  }

  async request(id: string, input: JsonObject, parentRun?: string): Promise<unknown> {
    const conversation = this.store.getConversation(id);
    if (input.action !== "connect" && input.role !== undefined)
      throw new Error("Роль можно выбрать только при подключении агента.");
    if (input.action === "status") return {
      models: chatAgentRoster(conversation),
      activities: this.connectedActivities(id).map(({ result, ...activity }) => ({ ...activity, ...(result ? { result: result.slice(0, 8000) } : {}) })),
    };
    if (input.action === "connect" || input.action === "disconnect") {
      const ref = modelRef(input);
      if (input.action === "connect") {
        if (!isChatAgentRole(input.role)) throw new Error("Укажите роль при подключении агента.");
        await this.connect(id, ref, input.role);
      } else {
        await this.control(id, { ...ref, action: "disconnect" });
      }
      const current = this.store.getConversation(id);
      return { models: chatAgentRoster(current) };
    }
    if (input.action !== "assign" && input.action !== "send" && input.action !== "wait" && input.action !== "stop")
      throw new Error("Неизвестное действие агента.");
    if (!isAgentSessionId(input.sessionId))
      throw new Error("Укажите sessionId подключённого агента из chat_agents status или connect.");
    const agent = this.connected(conversation, input.sessionId);
    const job = this.jobs.get(agent.sessionId);
    if (input.action === "wait") {
      if (job?.activity.status === "running") {
        let timer: ReturnType<typeof setTimeout> | undefined;
        job.waiters++;
        try { await Promise.race([job.done, new Promise(resolve => { timer = setTimeout(resolve, 20_000); })]); }
        finally { clearTimeout(timer); job.waiters--; }
      }
      this.connected(this.store.getConversation(id), agent.sessionId);
      return job?.activity ?? { sessionId: agent.sessionId, status: "idle" };
    }
    if (input.action === "stop") {
      if (job) await this.stop(job);
      return job?.activity ?? { sessionId: agent.sessionId, status: "idle" };
    }
    if (!chatAgentWorkAllowed(conversation.access)) throw new Error("Сначала разрешите работу в этом чате.");
    const role = chatAgentRole(conversation, agent)?.role ?? "general";
    const text = typeof input.message === "string" ? input.message.trim() : "";
    if (!text || text.length > 12000) throw new Error("Укажите задачу до 12 000 символов.");
    if (job?.activity.status === "running") {
      if (input.action !== "send" || !job.rpc || !job.started) throw new Error("Агент занят. Дождитесь запуска или используйте wait.");
      await job.rpc.request("steer", { message: text }, 15_000);
      job.parentRun = parentRun;
      return job.activity;
    }
    return this.assign(conversation, agent, text, role, job, parentRun);
  }

  async stopChat(id: string, forget = false): Promise<void> {
    await Promise.all([...this.jobs.entries()].filter(([, job]) => job.conversationId === id).map(([key, job]) => {
      if (forget) this.jobs.delete(key);
      return this.stop(job);
    }));
  }

  async shutdown(): Promise<void> {
    const jobs = [...this.jobs.values()];
    this.jobs.clear();
    await Promise.all(jobs.map(job => this.stop(job)));
  }

  private sessionDir(conversation: ConversationRecord, agent: ConnectedAgent): string {
    return path.join(this.store.getConversationChatDirectory(conversation), "agents", agent.sessionId);
  }

  private assign(conversation: ConversationRecord, agent: ConnectedAgent, text: string, role: ChatAgentRole, previous?: AgentJob, parentRun?: string): ChatAgentActivity {
    let resolve!: () => void;
    const done = new Promise<void>(finish => { resolve = finish; });
    const id = conversation.id;
    const job: AgentJob = { conversationId: id, model: { provider: agent.provider, model: agent.model }, parentRun, done, resolve,
      liveTools: {}, waiters: 0,
      historyVersion: (previous?.historyVersion ?? 0) + 1, activity: {
      sessionId: agent.sessionId, status: "running", task: text, startedAt: Date.now(),
    } };
    this.jobs.set(agent.sessionId, job);
    this.publish(id, this.view(job));
    void this.run(conversation, agent, text, role, job, previous);
    return { ...job.activity };
  }

  private async run(conversation: ConversationRecord, agent: ConnectedAgent, text: string, role: ChatAgentRole, job: AgentJob, previous?: AgentJob) {
    const id = conversation.id;
    const assertCurrent = () => {
      const current = this.store.getConversation(id);
      this.connected(current, agent.sessionId);
      if (!chatAgentWorkAllowed(current.access)) throw new Error("Сначала разрешите работу в этом чате.");
      if (this.jobs.get(agent.sessionId) !== job || job.activity.status !== "running") throw new Error("Задание агента остановлено.");
      return current;
    };
    try {
      await previous?.done;
      const cwd = await this.store.getConversationWorkingDirectory(conversation);
      const roots = await this.store.getConversationWorkspacePaths(conversation);
      assertCurrent();
      const appendSystemPrompt = [
        roots.length > 1 ? `Additional project directories:\n${roots.slice(1).join("\n")}` : "",
        `Assigned role: ${role}. ${chatAgentRoles[role].instruction}`,
      ].filter(Boolean).join("\n\n");
      const rpc = new PiRpcProcess({
        executablePath: process.execPath, enginePath: this.store.getEngineEntryPath(), cwd, agentDir: this.store.agentDir,
        sessionsDir: this.sessionDir(conversation, agent), sessionId: agent.sessionId, provider: agent.provider, model: agent.model,
        appendSystemPrompt: appendSystemPrompt || undefined,
        builtinPromptDisabled: this.store.getBuiltinPromptDisabled(),
        delegatedAgent: true,
        environment: { PI_DESKTOP_APP_ROOT: this.appRoot, PI_DESKTOP_PARENT_CONVERSATION_ID: id },
        planningExtensionPath: fileURLToPath(new URL("./chat-agent-permissions.js", import.meta.url)),
        generationSpeedExtensionPath: path.join(this.appRoot, "resources", "pi-llama-generation-speed", "index.js"),
        goalStatePath: path.join(this.store.dataDir, "desktop-state.json"),
        mcpEntryPath: "", mcpDirectTools: [],
        onEvent: event => this.handleEvent(job, event),
        onExtensionUi: request => {
          if (request.method === "setStatus" && request.statusKey === "tokenSpeed") this.updateTelemetry(job, "tokenSpeed", request.statusText);
          else if (request.method === "setWorkingMessage") this.updateTelemetry(job, "workingMessage", request.workingText);
          else rpc.sendExtensionUiResponse({ id: request.id, cancelled: true, confirmed: false });
        },
        onExit: error => void this.finish(job, "failed", error?.message ?? "Соединение с агентом закрыто."),
      });
      job.rpc = rpc;
      await rpc.start();
      assertCurrent();
      const state = await rpc.request<{ model?: ModelInfo }>("get_state", {}, 20_000);
      if (state.model?.provider !== agent.provider || state.model?.id !== agent.model)
        throw new Error("Движок не смог выбрать модель агента.");
      assertCurrent();
      await rpc.request("prompt", { message: text }, 15_000);
      job.started = true;
    } catch (error) {
      await this.finish(job, "failed", error instanceof Error ? error.message : String(error));
    }
  }

  private view(job: AgentJob): ChatAgentView {
    return {
      ...job.activity, historyVersion: job.historyVersion, liveMessage: job.liveMessage,
      ...(Object.keys(job.liveTools).length ? { liveTools: job.liveTools } : {}),
    };
  }

  private updateTelemetry(job: AgentJob, field: "tokenSpeed" | "workingMessage", text?: string) {
    if (job.activity.status !== "running" || text === job.activity[field]) return;
    job.activity[field] = text;
    this.publish(job.conversationId, this.view(job));
  }

  private publishLive(job: AgentJob) {
    job.liveTimer ??= setTimeout(() => {
      job.liveTimer = undefined;
      if (job.activity.status === "running") this.publish(job.conversationId, this.view(job));
    }, 180);
  }

  private handleEvent(job: AgentJob, event: JsonObject): void {
    if (job.activity.status !== "running") return;
    if (event.type === "message_update") {
      const delta = event.assistantMessageEvent as JsonObject | undefined;
      if (delta) {
        job.liveMessage = applyAssistantMessageDelta(job.liveMessage, delta);
        this.publishLive(job);
      }
    } else if (event.type === "message_end") {
      const message = event.message as JsonObject | undefined;
      if (message?.role === "assistant") {
        job.liveMessage = undefined;
        job.finalText = messageText(message.content).slice(0, 8000);
        job.finalError = message.stopReason === "error" || message.stopReason === "aborted"
          ? String(message.errorMessage || message.stopReason) : undefined;
      }
      if (message?.role === "assistant" || message?.role === "user" || message?.role === "toolResult") {
        job.historyVersion++;
        this.publish(job.conversationId, this.view(job));
      }
    } else if (typeof event.toolCallId === "string" && ["tool_execution_start", "tool_execution_update", "tool_execution_end"].includes(String(event.type))) {
      const { toolCallId } = event;
      const tool = job.liveTools[toolCallId] ?? {
        id: toolCallId, name: String(event.toolName ?? ""),
        args: event.args, startedAt: typeof event.toolStartedAt === "number" ? event.toolStartedAt : Date.now(),
        ...(typeof event.parentToolCallId === "string" ? { parentToolCallId: event.parentToolCallId } : {}),
      };
      job.liveTools = { ...job.liveTools, [toolCallId]: {
        ...tool, running: event.type !== "tool_execution_end",
        result: event.type === "tool_execution_update" ? event.partialResult : event.result,
        error: event.isError === true,
      } };
      job.activity.tool = Object.values(job.liveTools).find(item => item.running)?.name;
      if (event.type === "tool_execution_update") this.publishLive(job);
      else this.publish(job.conversationId, this.view(job), event.desktopFileMutation);
    } else if (event.type === "agent_settled") {
      const hasResult = Boolean(job.finalText?.trim());
      void this.finish(job, job.finalError || event.aborted || !hasResult ? "failed" : "done",
        job.finalError ?? (!hasResult ? "Агент не вернул ответ." : undefined));
    }
  }

  private stop(job: AgentJob): Promise<void> {
    return this.finish(job, "stopped");
  }

  private async finish(job: AgentJob, status: Exclude<ChatAgentActivity["status"], "idle" | "running">, error?: string): Promise<void> {
    if (job.activity.status !== "running") return job.done;
    job.activity = { ...job.activity, status, tool: undefined, workingMessage: undefined, result: status === "done" ? job.finalText : undefined, error: error?.slice(0, 2000) };
    clearTimeout(job.liveTimer);
    job.liveMessage = undefined;
    job.liveTools = {};
    job.historyVersion++;
    if (this.jobs.get(job.activity.sessionId) === job) {
      this.publish(job.conversationId, this.view(job));
      // An active wait already returns this completion as a tool result.
      if (!job.waiters && status !== "stopped") {
        const source = { ...job.model, sessionId: job.activity.sessionId, task: job.activity.task?.slice(0, 1200) };
        this.completed?.(job.conversationId, status === "done" && job.activity.result
          ? { ...source, status, result: job.activity.result }
          : { ...source, status: "failed", error: job.activity.error ?? "Агент не завершил задачу." }, job.parentRun);
      }
    }
    try {
      if (status === "stopped") await job.rpc?.request("abort", {}, 2000).catch(() => undefined);
      await job.rpc?.stop();
    } finally { job.resolve(); }
  }
}
