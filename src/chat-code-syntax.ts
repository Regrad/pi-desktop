const grammars = {
  bash: () => import("highlight.js/lib/languages/bash"),
  c: () => import("highlight.js/lib/languages/c"),
  cpp: () => import("highlight.js/lib/languages/cpp"),
  csharp: () => import("highlight.js/lib/languages/csharp"),
  css: () => import("highlight.js/lib/languages/css"),
  diff: () => import("highlight.js/lib/languages/diff"),
  go: () => import("highlight.js/lib/languages/go"),
  javascript: () => import("highlight.js/lib/languages/javascript"),
  json: () => import("highlight.js/lib/languages/json"),
  markdown: () => import("highlight.js/lib/languages/markdown"),
  powershell: () => import("highlight.js/lib/languages/powershell"),
  python: () => import("highlight.js/lib/languages/python"),
  rust: () => import("highlight.js/lib/languages/rust"),
  sql: () => import("highlight.js/lib/languages/sql"),
  typescript: () => import("highlight.js/lib/languages/typescript"),
  xml: () => import("highlight.js/lib/languages/xml"),
  yaml: () => import("highlight.js/lib/languages/yaml"),
};

const aliases = new Map(Object.entries({
  sh: "bash", "c++": "cpp", "c#": "csharp", cs: "csharp", html: "xml", js: "javascript", jsx: "javascript",
  md: "markdown", ps1: "powershell", py: "python", rs: "rust", ts: "typescript", tsx: "typescript", yml: "yaml",
}));

export async function highlightChatCode(source: string, language: string): Promise<string | undefined> {
  const name = aliases.get(language) ?? language;
  if (!Object.hasOwn(grammars, name)) return;
  const [{ default: hljs }, { default: grammar }] = await Promise.all([
    import("highlight.js/lib/core"), grammars[name as keyof typeof grammars](),
  ]);
  if (!hljs.getLanguage(name)) hljs.registerLanguage(name, grammar);
  return hljs.highlight(source, { language: name, ignoreIllegals: true }).value;
}
