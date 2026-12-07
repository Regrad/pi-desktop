import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export default function contextStatusExtension(pi: ExtensionAPI) {
  pi.registerTool({
    name: "context_status",
    label: "Статистика контекста",
    description: "Read Pi's current context-window statistics in tokens. Call this to verify the remaining context before reporting a context shortage or stopping for that reason. Null means the engine has no estimate yet. Let Pi manage context compaction automatically.",
    promptGuidelines: ["When the context budget matters, check context_status before making claims about the remaining tokens. If Pi has no estimate yet, continue normal work and let it handle compaction."],
    parameters: Type.Object({}, { additionalProperties: false }),
    async execute(_id, _params, signal, _onUpdate, ctx) {
      signal?.throwIfAborted();
      const usage = ctx.getContextUsage();
      const usedTokens = usage?.tokens ?? null;
      const result = {
        contextWindowTokens: usage?.contextWindow ?? null,
        estimatedUsedTokens: usedTokens,
        estimatedRemainingTokens: usage && usedTokens !== null ? Math.max(0, usage.contextWindow - usedTokens) : null,
      };
      return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result, details: undefined };
    },
  });
}
