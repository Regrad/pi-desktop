import { copyFile, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { findPackageJSON } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { patchServiceMessages, patchDesktopCompaction } from "./context-patch.js";
import { patchToolResultImages } from "./tool-result-images-patch.js";
import { patchMcpIndex, patchMcpProxy, patchMcpOnDemandInit, patchMcpOnDemandManager } from "../pi-mcp/config-patch.js";
import { patchCodemodeDiscoveryDescription, patchCodemodePlanning } from "../tool-routing/patch.js";
import { patchDesktopContinuation } from "./continuation-patch.js";
import { patchShellTimeout } from "./shell-timeout-patch.js";
import { patchShellEnvironment } from "./shell-env-patch.js";
import { patchWindowsBash } from "./windows-bash-patch.js";
import { patchRequestDiagnostics } from "./request-diagnostics-patch.js";
import { patchContextRecovery, patchTransportRecovery } from "./recovery-patch.js";
import { SUPPORTED_PI_VERSION } from "../pi-engine/version.js";

const bridgeRoot = path.dirname(fileURLToPath(import.meta.url));
async function requireVersion(root, version) {
  const file = path.join(root, "package.json");
  let pkg;
  try {
    pkg = JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    // Still fails closed: an unreadable manifest must stop the compatibility bridge.
    throw new Error(`Cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (pkg?.version !== version) throw new Error(`Pi Desktop compatibility requires ${pkg?.name ?? file} ${version}; found ${pkg?.version}`);
}
async function patchFile(file, patch) {
  const source = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(file));
  const result = patch(source);
  if (result !== source) await writeFile(file, result, "utf8");
}

function patchDesktopSystemPrompt(source, prompt) {
  const upstreamPreamble = JSON.stringify("You are a coding assistant running inside pi, a coding agent harness. Help users inspect files, run commands, and modify code.");
  const desktopIdentity = JSON.stringify("You are a coding assistant running inside Pi Desktop. Help users inspect files, run commands, and modify code.");
  const customPreamble = "promptSections.preamble = customPrompt;";
  const desktopPreamble = JSON.stringify(prompt);
  const desktopPrefix = JSON.stringify(prompt + "\n\n");
  const disabled = 'process.env.PI_DESKTOP_BUILTIN_PROMPT_DISABLED === "1"';
  const defaultWithPreference = `${disabled} ? ${desktopIdentity} : ${desktopPreamble}`;
  const customWithPreference = `promptSections.preamble = ${disabled} ? customPrompt : ${desktopPrefix} + customPrompt;`;
  if (source.includes(defaultWithPreference) && source.includes(customWithPreference)) return source;
  const original = [upstreamPreamble, desktopIdentity, desktopPreamble].find(value => source.split(value).length === 2);
  const originalCustom = [customPreamble, `promptSections.preamble = ${desktopPrefix} + customPrompt;`]
    .find(value => source.split(value).length === 2);
  if (!original || !originalCustom)
    throw new Error("Pi Desktop system prompt no longer matches pinned Pi.");
  return source.replace(original, () => defaultWithPreference).replace(originalCustom, () => customWithPreference);
}

export async function applyContextCompatibility(coreRoot) {
  await requireVersion(coreRoot, SUPPORTED_PI_VERSION);
  const directory = path.join(coreRoot, "dist", "core");
  await copyFile(path.join(bridgeRoot, "service-context.js"), path.join(directory, "desktop-service-context.js"));
  await patchFile(path.join(directory, "messages.js"), patchServiceMessages);
  await patchFile(path.join(directory, "compaction", "compaction.js"), patchDesktopCompaction);
  await patchFile(path.join(directory, "agent-session.js"), patchDesktopContinuation);
  const prompt = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path.join(bridgeRoot, "desktop-system-prompt.md"))).trimEnd();
  await patchFile(path.join(directory, "system-prompt.js"), source => patchDesktopSystemPrompt(source, prompt));
  await patchFile(path.join(directory, "tools", "bash.js"), patchShellTimeout);
  await patchFile(path.join(directory, "tools", "bash.js"), patchShellEnvironment);
  await copyFile(path.join(bridgeRoot, "windows-bash.js"), path.join(directory, "tools", "desktop-windows-bash.js"));
  await patchFile(path.join(directory, "tools", "bash.js"), patchWindowsBash);
  await patchFile(path.join(coreRoot, "dist", "extensions", "codemode", "tool.js"), patchCodemodeDiscoveryDescription);
  await patchFile(path.join(coreRoot, "dist", "extensions", "codemode", "execute.js"), patchCodemodePlanning);
}

export async function applyCoreRequestCompatibility(coreRoot) {
  await applyContextCompatibility(coreRoot);
  await applyRequestDiagnosticsCompatibility(coreRoot);
  const providerRoot = path.dirname(findPackageJSON("@earendil-works/pi-ai", pathToFileURL(path.join(coreRoot, "package.json")).href));
  await requireVersion(providerRoot, SUPPORTED_PI_VERSION);
  await patchFile(path.join(providerRoot, "dist", "api", "openai-completions.js"), patchToolResultImages);
}

export async function applyRequestDiagnosticsCompatibility(coreRoot) {
  await requireVersion(coreRoot, SUPPORTED_PI_VERSION);
  const providerRoot = path.dirname(findPackageJSON("@earendil-works/pi-ai", pathToFileURL(path.join(coreRoot, "package.json")).href));
  await requireVersion(providerRoot, SUPPORTED_PI_VERSION);
  const directory = path.join(providerRoot, "dist", "api");
  await patchFile(path.join(providerRoot, "dist", "utils", "overflow.js"), patchContextRecovery);
  await patchFile(path.join(providerRoot, "dist", "utils", "retry.js"), patchTransportRecovery);
  await copyFile(path.join(bridgeRoot, "request-diagnostics.js"), path.join(directory, "desktop-request-diagnostics.js"));
  await patchFile(path.join(directory, "openai-completions.js"), patchRequestDiagnostics);
}

export async function applyAddonRequestCompatibility(name, root) {
  if (name === "pi-mcp-adapter") {
    const version = JSON.parse(await readFile(path.join(root, "package.json"), "utf8")).version;
    if (version !== "5.1.0" && version !== "7.0.1") throw new Error(`Unsupported MCP Adapter ${version}`);
    await patchFile(path.join(root, "index.ts"), source => patchMcpIndex(source, version));
    await patchFile(path.join(root, "init.ts"), patchMcpOnDemandInit);
    await patchFile(path.join(root, "server-manager.ts"), source => patchMcpOnDemandManager(source, version));
    await patchFile(path.join(root, "proxy-modes.ts"), patchMcpProxy);
    await copyFile(path.join(bridgeRoot, "..", "pi-mcp", "desktop-config.js"), path.join(root, "desktop-config.js"));
    await copyFile(path.join(bridgeRoot, "..", "pi-mcp", "catalog.js"), path.join(root, "catalog.js"));
    const sources = await Promise.all(["config-patch.js", "on-demand-patch.js", "desktop-config.js", "catalog.js"]
      .map(file => readFile(path.join(bridgeRoot, "..", "pi-mcp", file), "utf8")));
    const fingerprint = createHash("sha256").update(JSON.stringify(sources)).digest("hex");
    await writeFile(path.join(root, "desktop-compatibility.json"), `${JSON.stringify({ format: 1, version, fingerprint })}\n`, "utf8");
  }
}
