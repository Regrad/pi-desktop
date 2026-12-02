import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { requestGoal } from "./goal-extension.js";

export default function appTestingExtension(pi: ExtensionAPI) {
  pi.registerTool({
    name: "desktop_app",
    label: "Тестирование приложений",
    description: "Test a local Windows application or game on a private Windows desktop. Launch defaults to background. Use mode visible only when the user asks to open the app on their desktop. Use state, screenshot, input, and optional PresentMon FPS.",
    parameters: Type.Object({
      action: Type.Union(["status", "launch", "state", "screenshot", "click", "move", "scroll", "key", "text", "stop", "fps"].map(action => Type.Literal(action))),
      mode: Type.Optional(Type.Union([Type.Literal("background"), Type.Literal("visible")])),
      windowId: Type.Optional(Type.String({ maxLength: 24 })),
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
      "Use an absolute local .exe path. Click, move and scroll use screenshot-relative coordinates and its frameId. Use state to discover windows, then choose windowId if needed.",
      "When screenshot returns an image block, use image(block) in codemode. Window messages work with compatible controls. If an app cannot provide a frame or receive this input, report the limitation and keep the user's desktop untouched.",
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
