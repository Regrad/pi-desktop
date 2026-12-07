import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { readFileSync } from "node:fs";
import { translateUi } from "../shared/interface-language.js";
import { chatAgentRoster, isChatAgentRole, sameAgentModel } from "../shared/chat-agents.js";
import type { ConversationRecord } from "../shared/types.js";
import { requestGoal } from "./goal-extension.js";
import { stateContext } from "./state-context.js";

function currentState(): { conversation?: ConversationRecord; interfaceLanguage?: "ru" | "en" } {
  const file = process.env.PI_DESKTOP_GOAL_STATE_FILE;
  if (!file) return {};
  const state = JSON.parse(readFileSync(file, "utf8"));
  return {
    conversation: state.conversations?.find((item: ConversationRecord) => item.id === process.env.PI_DESKTOP_CONVERSATION_ID),
    interfaceLanguage: state.interfaceLanguage,
  };
}

const model = { provider: Type.String({ minLength: 1, maxLength: 255 }), model: Type.String({ minLength: 1, maxLength: 512 }) };
const sessionId = Type.String({ minLength: 36, maxLength: 36,
  description: "Required for assign, send, wait and stop. Copy the connected agent's sessionId from connect or status." });

export default function chatAgentsExtension(pi: ExtensionAPI) {
  const project = stateContext(pi, "desktop_chat_agent_state", ["chat_agents"], "models");
  pi.on("context", event => {
    const { conversation } = currentState();
    const available = chatAgentRoster(conversation);
    const models = available.length ? available : undefined;
    return { messages: project(event.messages, models,
      `<pi_desktop_service_context source="chat-agents">Current helper models (configuration, not a user request): ${JSON.stringify(models ?? [])}. Entries with a sessionId are connected. If none are connected, work alone.</pi_desktop_service_context>`,
      value => JSON.stringify(value ?? [])) };
  });
  pi.registerTool({
    name: "chat_agents",
    label: "Агенты чата",
    description: "Coordinate separately configured Pi Desktop agents. Work alone unless an agent is connected or the user explicitly asks to connect one. status lists allowed models, active sessions, and progress. Use connect and disconnect only at the user's explicit request, with the exact provider and model from status. The user must have enabled the model in the Agents menu before connect. Disconnect asks for confirmation. In Agree first, assign and send require the user's task approval and their next message to begin. assign starts a bounded task and returns immediately, send gives follow-up instructions, and stop interrupts the task. Completion is delivered automatically to this chat. Use wait (up to 20 seconds) only if you need the result before continuing. Give only the context needed for that task. Coordinate edits in the shared project to avoid conflicts. Incorporate the agent's result and write the final answer yourself.",
    promptGuidelines: [
      "Choose a role when you connect an agent: coder implements, reviewer checks, researcher investigates, and general handles other bounded tasks. Each connected agent keeps its role across assignments and follow-ups. Read the saved role in status before delegating, and give the agent work that fits that role. When reconnecting to continue the same work, reuse the saved role.",
      "Use the connected agent's sessionId for assign, send, wait and stop. Get it from status if you do not have it. If wait returns running, the agent is still working. You can wait again when you need its result before proceeding.",
      "When the user asks for an agent as the coder or you assign implementation to a Coder, keep that agent responsible for the delegated implementation through review. Inspect and test the result yourself, then send any required fixes and follow-up changes within that task back to the coder. Keep reviewing until the fixes are verified. If the coder cannot finish, tell the user and obtain their agreement before taking over the delegated edits, unless the user already authorized that fallback.",
    ],
    parameters: Type.Object({
      action: Type.Union([Type.Literal("status"), Type.Literal("connect"), Type.Literal("disconnect"),
        Type.Literal("assign"), Type.Literal("send"), Type.Literal("wait"), Type.Literal("stop")]),
      provider: Type.Optional(model.provider), model: Type.Optional(model.model),
      sessionId: Type.Optional(sessionId), message: Type.Optional(Type.String({ minLength: 1, maxLength: 12000 })),
      role: Type.Optional(Type.Union([Type.Literal("general"), Type.Literal("coder"), Type.Literal("reviewer"), Type.Literal("researcher")],
        { description: "Required for connect. The role applies for the life of this connection. Omit for all other actions." })),
    }, {
      additionalProperties: false,
      allOf: [
        { if: { properties: { action: { enum: ["assign", "send", "wait", "stop"] } } }, then: { required: ["sessionId"] } },
        { if: { properties: { action: { enum: ["assign", "send"] } } }, then: { required: ["message"] } },
        { if: { properties: { action: { enum: ["connect", "disconnect"] } } }, then: { required: ["provider", "model"] } },
        { if: { properties: { action: { const: "connect" } } }, then: { required: ["role"] } },
      ],
    }),
    async execute(_id, params, signal, _update, ctx) {
      signal?.throwIfAborted();
      const role = params.role;
      if (params.action === "connect" ? !isChatAgentRole(role) : role !== undefined)
        throw new Error("Specify a valid role for connect only.");
      if (params.action === "connect" || params.action === "disconnect") {
        if (!params.provider || !params.model) throw new Error("Specify the provider and model from status.");
        const { conversation, interfaceLanguage } = currentState();
        const allowed = conversation?.agents?.find(agent => sameAgentModel(agent, params));
        if (!allowed) throw new Error("The user must first check this model in the chat's Agents menu.");
        const connecting = params.action === "connect";
        if (connecting === Boolean(allowed.sessionId))
          return { content: [{ type: "text", text: connecting ? "The agent is already connected." : "The agent is already disconnected." }], details: undefined };
        if (!connecting) {
          const title = translateUi("Отключить агента?", interfaceLanguage ?? "en");
          const confirmed = await ctx.ui.confirm(title, `${params.provider} / ${params.model}`, { signal });
          if (!confirmed) return { content: [{ type: "text", text: "The user did not confirm the requested change." }], details: undefined };
        }
      }
      const result = await requestGoal("chat_agents", params, signal);
      const waiting = params.action === "wait" && result && typeof result === "object" && "status" in result && result.status === "running";
      return { content: [{ type: "text", text: JSON.stringify(result) }], details: waiting ? { agentWaitPending: true } : undefined };
    },
  });
}
