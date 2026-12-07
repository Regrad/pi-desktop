// Application-owned SDK host, intentionally independent of Pi's CLI options,
// update notifications, executable discovery and terminal startup lifecycle.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createAgentSessionServices, createAgentSessionFromServices, createAgentSessionRuntime,
  SessionManager, SettingsManager, resolveCliModel, initTheme,
} from "@earendil-works/pi-coding-agent";
import {
  builtInExtensions, takeOverStdout, applyHttpProxySettings,
  configureHttpDispatcher, resolveModelScope, initializeThemeValidation,
} from "./bindings.mjs";
import { runRpcMode } from "./protocol.js";
import { preserveLensAdvisories } from "../pi-rpc-bridge/service-context.js";
import { createWebSearch } from "../pi-web-search/index.mjs";

function desktopContextExtension(pi) {
  pi.on("context_with_system", event => preserveLensAdvisories(event.messages, pi));
}

process.title = 'Pi Desktop Engine';
process.env.PI_CODING_AGENT = 'true';
process.env.AI_AGENT = 'pi';
process.env.PI_SKIP_VERSION_CHECK = '1';

// recheck starts its helper with spawn, which needs a physical path.
const archive = fileURLToPath(new URL("../../", import.meta.url));
if (process.platform === "win32" && path.basename(archive) === "app.asar") {
  const unpacked = path.join(path.dirname(archive), "app.asar.unpacked", "node_modules");
  for (const [key, relative] of [["RECHECK_BIN", "recheck-windows-x64/recheck.exe"], ["RECHECK_JAR", "recheck-jar/recheck.jar"]]) {
    const physical = path.join(unpacked, relative);
    if (!process.env[key] && existsSync(physical)) process.env[key] = physical;
  }
}

takeOverStdout();
configureHttpDispatcher();
try {
  initializeThemeValidation();
  const options = JSON.parse(process.env.PI_DESKTOP_ENGINE_OPTIONS || "{}");
  delete process.env.PI_DESKTOP_ENGINE_OPTIONS;
  process.env.PI_DESKTOP_BUILTIN_PROMPT_DISABLED = options.builtinPromptDisabled === true ? "1" : "0";
  const cwd = options.cwd || process.cwd();
  const agentDir = options.agentDir || process.env.PI_CODING_AGENT_DIR;
  if (!agentDir || !options.sessionsDir) throw new Error("Embedded engine requires agentDir and sessionsDir");
  const sessionFile = options.sessionFile || (options.sessionId && SessionManager.findById(cwd, options.sessionId, options.sessionsDir));
  const sessionManager = sessionFile
    ? SessionManager.open(sessionFile, options.sessionsDir, cwd)
    : SessionManager.create(cwd, options.sessionsDir, { id: options.sessionId || randomUUID() });
  const runtime = await createAgentSessionRuntime(async ({ cwd, agentDir, sessionManager, sessionStartEvent }) => {
    const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    const globalPromptPath = path.join(agentDir, "APPEND_SYSTEM.md");
    // Keep file paths so reload reads saved edits; project context must not replace global rules.
    const appendSystemPrompt = [...new Set([
      ...(existsSync(globalPromptPath) ? [globalPromptPath] : []),
      ...(options.appendSystemPrompt ? [options.appendSystemPrompt] : []),
    ])];
    const services = await createAgentSessionServices({
      cwd, agentDir, settingsManager,
      modelRuntimeSignal: AbortSignal.timeout(15_000),
      extensionFlagValues: new Map(Object.entries(options.extensionFlags || {})),
      resourceLoaderOptions: {
        additionalExtensionPaths: options.extensions || [],
        disabledBuiltinExtensions: ["mcp"],
        extensionFactories: [...builtInExtensions, desktopContextExtension, createWebSearch(agentDir)],
        noExtensions: options.isolated || options.delegatedAgent, noSkills: options.isolated,
        noPromptTemplates: options.isolated, noThemes: options.isolated,
        noContextFiles: options.isolated,
        appendSystemPrompt,
      },
    });
    const selection = resolveCliModel({ cliProvider: options.provider, cliModel: options.model,
      cliThinking: options.thinkingLevel, modelRuntime: services.modelRuntime });
    if (selection.error) throw new Error(selection.error);
    const patterns = settingsManager.getEnabledModels();
    const scopedModels = patterns?.length
      ? await resolveModelScope(patterns, services.modelRuntime, { signal: AbortSignal.timeout(15_000) }) : [];
    const created = await createAgentSessionFromServices({ services, sessionManager, sessionStartEvent,
      model: selection.model, thinkingLevel: options.thinkingLevel || selection.thinkingLevel,
      scopedModels, noTools: options.isolated ? "builtin" : undefined });
    if (created.session.model && (options.thinkingLevel !== undefined || selection.thinkingLevel !== undefined)) {
      created.session.setThinkingLevel(created.session.thinkingLevel);
    }
    const diagnostics = [...services.diagnostics,
      ...services.resourceLoader.getExtensions().errors.map(({ path, error }) => ({ type: "error", message: `Failed to load extension "${path}": ${error}` })),
      ...(selection.warning ? [{ type: "warning", message: selection.warning }] : [])];
    return { ...created, services, diagnostics };
  }, { cwd: sessionManager.getCwd(), agentDir, sessionManager });
  for (const diagnostic of runtime.diagnostics) console.error(diagnostic.message);
  if (runtime.diagnostics.some(item => item.type === "error")) throw new Error("Embedded engine initialization failed");
  const settings = runtime.services.settingsManager;
  applyHttpProxySettings(settings.getGlobalSettings().httpProxy);
  configureHttpDispatcher(settings.getHttpIdleTimeoutMs());
  initTheme(settings.getTheme(), false);
  await runRpcMode(runtime);
} catch (error) {
  console.error(error?.stack || String(error));
  process.exit(1);
}
