import { createFindToolDefinition, createGrepToolDefinition, createLsToolDefinition, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isPlanning, planningToolAllowed } from "../shared/planning.js";
import { chatAgentWorkAllowed } from "../shared/chat-agents.js";
import { readDesktopAccess, readDesktopPlanning } from "./planning-extension.js";

function requireWorkPermission() {
  if (!chatAgentWorkAllowed(readDesktopAccess())) throw new Error("Agent work requires the parent chat's active approval.");
}

export default function delegatedAgentPermissions(pi: ExtensionAPI) {
  pi.on("session_start", (_event, ctx) => {
    const inventory = new Set(pi.getAllTools().map(tool => tool.name));
    for (const create of [createFindToolDefinition, createGrepToolDefinition, createLsToolDefinition]) {
      const tool = create(ctx.cwd);
      if (!inventory.has(tool.name)) pi.registerTool(tool);
    }
    pi.setActiveTools([...new Set([...pi.getActiveTools(), "grep", "find", "ls"])]);
  });
  pi.on("before_agent_start", event => {
    requireWorkPermission();
    return {
      systemPrompt: `${event.systemPrompt}\n\nYou are a delegated agent in Pi Desktop. Complete the task assigned by the main agent in this separate session. The project is shared: coordinate edits via the main agent and stay within the assigned scope. Return a concise result with evidence and report blockers. The main agent writes the user-facing answer. Follow the live permissions of the parent chat.`,
    };
  });
  pi.on("tool_call", event => {
    requireWorkPermission();
    if (isPlanning(readDesktopPlanning()) && !planningToolAllowed(event.toolName, event.input))
      return { block: true, reason: "The parent chat currently permits only read-only investigation." };
  });
  pi.on("user_bash", () => {
    if (!chatAgentWorkAllowed(readDesktopAccess()) || isPlanning(readDesktopPlanning()))
      return { result: { output: "The parent chat currently permits only read-only investigation.", exitCode: 1, cancelled: false, truncated: false } };
  });
}
