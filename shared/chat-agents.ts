import { accessLocked } from "./access.js";
import type { ConversationAccess, ConversationRecord, JsonObject, LiveToolActivity } from "./types.js";

export function chatAgentWorkAllowed(access?: ConversationAccess): boolean {
  return !accessLocked(access) && (access?.mode === "full" || access?.started === true);
}

export interface AgentModelRef {
  provider: string;
  model: string;
}

/** An entry permits the model. A session ID records a separate user-approved connection. */
export interface ChatAgentPreference extends AgentModelRef {
  sessionId?: string;
}

export const chatAgentRoles = {
  general: {
    label: "Помощник",
    instruction: "Handle the delegated task using the tools appropriate to its scope.",
  },
  coder: {
    label: "Кодер",
    instruction: "Implement the assigned changes, verify them, and report files changed and checks run. Expect review from the main agent and apply its follow-up corrections to your implementation.",
  },
  reviewer: {
    label: "Ревьюер",
    instruction: "Review the assigned work and report concrete findings with evidence, impact and file references. Leave the reviewed implementation untouched.",
  },
  researcher: {
    label: "Исследователь",
    instruction: "Investigate the assigned question. Read the relevant sources and report findings, evidence and uncertainties. Leave project files untouched.",
  },
} as const;

export type ChatAgentRole = keyof typeof chatAgentRoles;

export interface ChatAgentRoleSetting extends AgentModelRef {
  role: ChatAgentRole;
}

export function isChatAgentRole(value: unknown): value is ChatAgentRole {
  return typeof value === "string" && Object.hasOwn(chatAgentRoles, value);
}

export function chatAgentRole(conversation: Pick<ConversationRecord, "agentRoles">, model: AgentModelRef) {
  const saved = conversation.agentRoles?.find(item => sameAgentModel(item, model));
  return saved && isChatAgentRole(saved.role) ? saved : undefined;
}

export function chatAgentRoster(conversation?: ConversationRecord) {
  if (!conversation) return [];
  return (conversation.agents ?? []).filter(agent => !sameAgentModel(agent, conversation)).map(agent => {
    const role = chatAgentRole(conversation, agent)?.role ?? (agent.sessionId ? "general" : undefined);
    return role ? { ...agent, role } : agent;
  });
}

export type ChatAgentStatus = "idle" | "running" | "done" | "failed" | "stopped";

export interface ChatAgentActivity {
  sessionId: string;
  status: ChatAgentStatus;
  startedAt?: number;
  task?: string;
  tool?: string;
  result?: string;
  error?: string;
  tokenSpeed?: string;
  workingMessage?: string;
}

export interface ChatAgentView extends ChatAgentActivity {
  liveMessage?: JsonObject;
  liveTools?: Record<string, LiveToolActivity>;
  historyVersion?: number;
}

export type ChatAgentCompletion = AgentModelRef & { sessionId: string; task?: string } & (
  | { status: "done"; result: string }
  | { status: "failed"; error: string }
);

export type ChatAgentControl =
  | (AgentModelRef & { action: "allow"; allowed: boolean })
  | (AgentModelRef & { action: "disconnect" })
  | { action: "stop"; sessionId: string };

export function sameAgentModel(a: AgentModelRef, b: Partial<AgentModelRef>): boolean {
  return a.provider === b.provider && a.model === b.model;
}

export function isAgentSessionId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
}
