// Keep context-only continuation inside Pi's normal run/settlement lifecycle.
// Applied to generated SDK output, leaving the imported upstream sources intact.
export function patchDesktopContinuation(source) {
  const normalized = source.replace(/\r\n/g, "\n");
  if (normalized.includes("async _prepareRun(trigger, contextOnly = false) {")) return source;
  for (const anchor of [
    "async _startRun(trigger, onStarted)",
    "messages = await this._prepareRun(trigger);",
    "async _prepareRun(trigger) {",
    "if (lastAssistant) {\n            await this._checkCompaction(lastAssistant, false);",
    "emitBeforeAgentStart(trigger, this._baseSystemPromptOptions)",
    'if (trigger.messageType === "custom") {\n            messages.push(trigger.message);\n        }\n        else {',
    "await this.agent.prompt(messages);",
    "_omitRecoveryAttempt(message)",
    "_findLastAssistantMessage()",
  ]) {
    if (!normalized.includes(anchor)) {
      throw new Error("Pi Desktop continuation bridge no longer matches pinned Pi; review before applying.");
    }
  }
  const patched = normalized
    .replace("async _startRun(trigger, onStarted)", "async _startRun(trigger, onStarted, contextOnly = false)")
    .replace("messages = await this._prepareRun(trigger);", "messages = await this._prepareRun(trigger, contextOnly);")
    .replace("await this.agent.prompt(messages);", "if (contextOnly && messages.length === 0) await this.agent.continue();\n            else await this.agent.prompt(messages);")
    .replace("async _prepareRun(trigger) {", "async _prepareRun(trigger, contextOnly = false) {")
    .replace("if (lastAssistant) {\n            await this._checkCompaction(lastAssistant, false);",
      "if (!contextOnly && lastAssistant) {\n            await this._checkCompaction(lastAssistant, false);")
    .replace('if (trigger.messageType === "custom") {\n            messages.push(trigger.message);\n        }\n        else {',
      'if (!contextOnly && trigger.messageType === "custom") {\n            messages.push(trigger.message);\n        }\n        else if (!contextOnly) {')
    .replace("async _startRun(trigger, onStarted, contextOnly = false) {", `desktopDiscardPausedResponse() {
        const last = this._findLastAssistantMessage();
        if (last?.role === "assistant" && (last.stopReason === "aborted" || last.stopReason === "error")) {
            this._omitRecoveryAttempt(last);
        }
    }
    async desktopContinue() {
        if (this.isStreaming || this.isCompacting) throw new Error("Thread is not idle");
        this.desktopDiscardPausedResponse();
        // Use the ordinary preparation hooks without adding a resume message to the transcript.
        const message = { role: "custom", customType: "desktop_resume_context", content: "", display: false, timestamp: Date.now() };
        await this._startRun({ messageType: "custom", message }, undefined, true);
    }
    async _startRun(trigger, onStarted, contextOnly = false) {`);
  return source.includes("\r\n") ? patched.replace(/\n/g, "\r\n") : patched;
}
