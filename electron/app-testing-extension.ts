import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { requestGoal } from "./goal-extension.js";

export default function appTestingExtension(pi: ExtensionAPI) {
  pi.registerTool({
    name: "desktop_app",
    label: "Тестирование приложений",
    description: "Test a Windows application or game on the configured separate computer. Launch runs in the background. Use state, screenshot, and input to test it. Use fps for a PresentMon measurement on the runner. Use show only if the user asks to see the running VM.",
    parameters: Type.Object({
      action: Type.Union(["status", "launch", "state", "focus", "screenshot", "click", "move", "scroll", "key", "text", "stop", "fps", "show"].map(action => Type.Literal(action))),
      executable: Type.Optional(Type.String({ maxLength: 1024 })),
      cwd: Type.Optional(Type.String({ maxLength: 1024 })),
      arguments: Type.Optional(Type.Array(Type.String({ maxLength: 4096 }), { maxItems: 64 })),
      frameId: Type.Optional(Type.String({ maxLength: 36 })),
      x: Type.Optional(Type.Integer({ minimum: 0, maximum: 32767 })),
      y: Type.Optional(Type.Integer({ minimum: 0, maximum: 32767 })),
      button: Type.Optional(Type.Union([Type.Literal("left"), Type.Literal("right")])),
      delta: Type.Optional(Type.Integer({ minimum: -12000, maximum: 12000 })),
      key: Type.Optional(Type.String({ maxLength: 64 })),
      text: Type.Optional(Type.String({ maxLength: 10000 })),
      seconds: Type.Optional(Type.Integer({ minimum: 2, maximum: 12 })),
    }, { additionalProperties: false }),
    promptGuidelines: [
      "Use an absolute .exe path on the test computer. Click and move use pixel coordinates relative to the most recent screenshot and require its frameId.",
      "When screenshot returns an image block, use image(block) in codemode. Show a VM only on explicit request. If the test computer is unavailable, report it and keep the user's desktop untouched.",
    ],
    async execute(_id, args, signal) {
      const { data, mimeType, ...result } = await requestGoal("desktop_app", args, signal) as Record<string, unknown>;
      return { details: undefined, content: [
        { type: "text" as const, text: JSON.stringify(result) },
        ...(typeof data === "string" && mimeType === "image/png" ? [{ type: "image" as const, data, mimeType }] : []),
      ] };
    },
  });
}
