import type { ConversationAccess, ConversationRecord } from "./types.js";

export const defaultAccess = (): ConversationAccess => ({ mode: "confirm", phase: "idle", revision: 0 });
export const accessLocked = (state?: ConversationAccess): boolean => state?.mode !== "full" && !(state?.mode === "confirm" && state.phase === "approved"
  && Number.isSafeInteger(state.revision) && state.revision > 0 && typeof state.proposal?.description === "string" && Boolean(state.proposal.description.trim()));
export function closeAccess(state?: ConversationAccess): ConversationAccess {
  return { mode: state?.mode ?? "confirm", phase: "idle", revision: (state?.revision ?? 0) + 1 };
}
export function proposeAccess(input: Record<string, unknown>, state?: ConversationAccess): ConversationAccess {
  if (Object.keys(input).some(key => !["description", "targets", "risks"].includes(key))) throw new Error("Разрешение выдаёт только пользователь в интерфейсе.");
  if (typeof input.description !== "string" || !input.description.trim() || input.description.length > 16000)
    throw new Error("Опишите предлагаемые изменения в чате: до 16000 символов.");
  if (input.targets !== undefined && (!Array.isArray(input.targets) || input.targets.length > 20 || input.targets.some(x => typeof x !== "string" || !x.trim() || x.length > 500)))
    throw new Error("Укажите до 20 файлов или объектов изменения.");
  if (input.risks !== undefined && (typeof input.risks !== "string" || input.risks.length > 2000)) throw new Error("Описание рисков: до 2000 символов.");
  return { mode: state?.mode ?? "confirm", phase: "review", revision: (state?.revision ?? 0) + 1,
    proposal: { description: input.description.trim(), targets: input.targets as string[] ?? [], risks: String(input.risks ?? "").trim() } };
}
export function controlAccess(action: string, revision: number, state?: ConversationAccess): ConversationAccess {
  if (!Number.isSafeInteger(revision) || revision !== (state?.revision ?? 0)) throw new Error("Предложение изменилось. Проверьте актуальный вариант.");
  if (action === "full" || action === "confirm") return { ...closeAccess(state), mode: action };
  if (action === "cancel") return closeAccess(state);
  if (action !== "approve" || state?.mode !== "confirm" || state.phase !== "review" || !state.proposal?.description.trim())
    throw new Error("Сначала дождитесь предложения изменений.");
  return { ...state, phase: "approved", started: false, revision: state.revision + 1 };
}
export function accessTaskOpen(conversation: Pick<ConversationRecord, "plan" | "goal" | "planning">): boolean {
  return Boolean(conversation.plan?.steps.some(step => !["completed", "skipped"].includes(step.status))
    || conversation.goal && !["complete", "budget_limited"].includes(conversation.goal.status)
    || conversation.planning?.phase === "implementation");
}
export function accessContext(state?: ConversationAccess): string {
  const value = state ?? defaultAccess();
  const status = value.mode === "full" ? "Full access selected by the user."
    : value.phase === "approved" ? (value.started
      ? "The user approved the proposal below and sent a message to begin. Permission covers this task across tool calls and continuation turns, not unrelated tasks or extra scope."
      : "The user granted permission for the proposal below but has not sent a message to begin. Do not start generation, tools or automatic continuation. Wait for the user's next ordinary message.")
    : "Agree first: read-only investigation and discussion. Use native read/ls/find/grep and web tools to investigate. Changes, shell commands, generation, editor/MCP connections, editor preflight and working-checklist writes are blocked. Explain the concrete proposal, affected targets and material risks ONCE in visible chat text, then call request_changes with {} as your final action. The application binds approval to that text and ends the turn; do not repeat the proposal in tool arguments or add a waiting message. Only the user clicking Allow changes grants permission. Questions, clarifications, chat words and checklist activity never grant permission. Use the working checklist and notebook for ordinary tasks. The detailed document can only be used in Plan mode.";
  return `<pi_desktop_service_context source="access">\n${status}\n${JSON.stringify(value)}\nPlan mode, when enabled, still blocks implementation until its document is approved.\n</pi_desktop_service_context>`;
}
const accessPolicyBase = "The latest desktop access state controls tool access. Never infer permission from a user clarification, a proposed plan, a checklist, historical approval or your own statement that work is approved. In Plan mode, submit the implementation plan through the plan panel for review. Outside Plan mode, use the access mode's approval workflow. In Agree first, investigate with native reads and web tools before approval. Defer editor/MCP startup, preflight, generation and writes until interface approval and the user's next message. Explain the proposal once in visible chat text, then call request_changes with {} as the final action. Pi Desktop captures that text and ends the turn automatically; do not repeat it in arguments or add a waiting reply. A chat message does not replace interface approval in Agree first. Do not call request_changes in Full access. Access approval covers the specified task, not extra scope; pause keeps it, completion closes it.";

export function accessPolicy(builtinPromptDisabled: boolean): string {
  return builtinPromptDisabled ? accessPolicyBase : accessPolicyBase +
    " In Full access, explain the proposed modifications in the chat, explicitly ask for approval, and end the turn. Wait for a user message explicitly approving that proposal before making changes.";
}
