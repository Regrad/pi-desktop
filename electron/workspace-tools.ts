import { execFile } from "node:child_process";
import { lstat, mkdir, open, opendir, realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { imageSize } from "image-size";
import type { ConversationWorktree, WorkspaceFile, WorkspaceFilePreview, WorktreeOptions } from "../shared/workspace-tools.js";

const run = promisify(execFile);
const git = (cwd: string, args: string[], timeout = 7000) => run("git", args, { cwd, windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024 });
const within = (root: string, file: string) => {
  const relative = path.relative(root, file);
  return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
};

export async function worktreeOptions(project: string): Promise<WorktreeOptions> {
  const { stdout } = await git(project, ["for-each-ref", "--format=%(refname)", "refs/heads"]);
  const prefix = "refs/heads/";
  const branches = stdout.split(/\r?\n/).filter(ref => ref.startsWith(prefix)).map(ref => ref.slice(prefix.length));
  const current = await git(project, ["symbolic-ref", "-q", "HEAD"]).catch(() => undefined);
  const ref = current?.stdout.trim();
  return { branches, currentBranch: ref?.startsWith(prefix) ? ref.slice(prefix.length) : undefined };
}

export async function createWorktree(project: string, dataDir: string, chatId: string, baseBranch: string): Promise<ConversationWorktree> {
  const { branches } = await worktreeOptions(project);
  if (!branches.includes(baseBranch)) throw new Error("Выберите существующую локальную ветку Git.");
  if (!/^[\w-]+$/.test(chatId)) throw new Error("Некорректный идентификатор чата.");
  const repository = await git(project, ["rev-parse", "--show-toplevel"]);
  const relativeProject = path.relative(await realpath(repository.stdout.trim()), await realpath(project));
  if (relativeProject.startsWith("..") || path.isAbsolute(relativeProject)) throw new Error("Рабочая папка находится вне репозитория.");
  const managedRoot = path.join(dataDir, "worktrees");
  await mkdir(managedRoot, { recursive: true });
  const root = await realpath(managedRoot);
  if (!within(await realpath(dataDir), root)) throw new Error("Папка рабочих копий находится вне данных приложения.");
  const destination = path.join(root, chatId);
  const branch = `pi-desktop/${chatId}`;
  const initialCommit = (await git(project, ["rev-parse", "--verify", `refs/heads/${baseBranch}^{commit}`])).stdout.trim();
  await git(project, ["worktree", "add", "-b", branch, "--", destination, initialCommit], 120_000);
  const tree = { root: destination, path: path.join(destination, relativeProject), branch, baseBranch, initialCommit };
  if (!(await lstat(tree.path).catch(() => undefined))?.isDirectory()) {
    await discardNewWorktree(project, tree).catch(() => {});
    throw new Error("Папка проекта отсутствует в выбранной ветке.");
  }
  return tree;
}

export async function discardNewWorktree(project: string, tree: ConversationWorktree): Promise<void> {
  // Git refuses removal if a hook or another process wrote changes into it.
  await git(project, ["worktree", "remove", "--", tree.root]);
  await git(project, ["update-ref", "-d", `refs/heads/${tree.branch}`, tree.initialCommit]);
}

const maxFiles = 30_000;
const skipDirectories = new Set([".git", ".svn", ".hg", "node_modules", "$recycle.bin", "system volume information"]);

async function scanFiles(root: string): Promise<string[]> {
  // Git supplies tracked and unignored files without traversing dependency trees.
  const listed = await git(root, ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "."]).catch(() => undefined);
  if (listed) return [...new Set(listed.stdout.split("\0").filter(Boolean))].slice(0, maxFiles);

  const files: string[] = [], directories = [""];
  for (let index = 0; index < directories.length && index < maxFiles && files.length < maxFiles; index++) {
    const directory = directories[index];
    const entries = await opendir(path.join(root, directory)).catch(() => undefined);
    if (!entries) continue;
    for await (const entry of entries) {
      const relative = path.join(directory, entry.name);
      if (entry.isDirectory() && !skipDirectories.has(entry.name.toLowerCase()) && directories.length < maxFiles) directories.push(relative);
      else if (entry.isFile()) files.push(relative);
      if (files.length >= maxFiles) break;
    }
  }
  return files;
}

const indexes = new Map<string, { expires: number; files: Promise<string[]> }>();
function fileIndex(root: string): Promise<string[]> {
  const recent = indexes.get(root);
  if (recent && recent.expires > Date.now()) return recent.files;
  if (indexes.size >= 12) indexes.delete(indexes.keys().next().value!);
  const files = scanFiles(root);
  indexes.set(root, { expires: Date.now() + 10_000, files });
  return files;
}

function rank(file: string, query: string): number {
  if (!query) return 1;
  const full = file.toLowerCase().replaceAll("\\", "/");
  const base = full.slice(full.lastIndexOf("/") + 1);
  if (base === query) return 0;
  if (base.startsWith(query)) return 1;
  if (base.includes(query)) return 2;
  if (full.includes(query)) return 3;
  return -1;
}

export async function searchWorkspaceFiles(roots: string[], query: string): Promise<WorkspaceFile[]> {
  if (typeof query !== "string" || query.length > 240) throw new Error("Некорректный запрос поиска файлов.");
  const needle = query.trim().toLowerCase().replaceAll("\\", "/");
  const matches = (await Promise.all([...new Set(roots)].map(async root => {
    const files = await fileIndex(root);
    return files.flatMap(relativePath => {
      const score = rank(relativePath, needle), absolute = path.resolve(root, relativePath);
      return score >= 0 && within(root, absolute) ? [{ score, root, path: absolute, relativePath }] : [];
    });
  }))).flat();
  matches.sort((a, b) => a.score - b.score || a.relativePath.length - b.relativePath.length || a.relativePath.localeCompare(b.relativePath));
  return [...new Map(matches.map(match => [process.platform === "win32" ? match.path.toLowerCase() : match.path, match])).values()]
    .slice(0, 40).map(({ root, path, relativePath }) => ({ root, path, relativePath }));
}

export async function previewWorkspaceFile(roots: string[], file: string): Promise<WorkspaceFilePreview> {
  if (typeof file !== "string" || !path.isAbsolute(file) || !roots.some(root => within(root, file)))
    throw new Error("Файл находится вне рабочей папки чата.");
  const actual = await realpath(file);
  const contained = await Promise.all(roots.map(async root => {
    try { return within(root, file) && within(await realpath(root), actual); } catch { return false; }
  }));
  if (!contained.includes(true) || !(await lstat(actual)).isFile()) throw new Error("Файл находится вне рабочей папки чата.");
  const handle = await open(actual, "r");
  try {
    const { size } = await handle.stat();
    const imageTypes: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
    const image = imageTypes[path.extname(actual).toLowerCase()];
    const limit = 128 * 1024;
    if (image && size > 2 * 1024 * 1024) return { kind: "unsupported" };
    const data = Buffer.alloc(Math.min(size, image ? size : limit));
    const { bytesRead } = await handle.read(data, 0, data.length, 0);
    const bytes = data.subarray(0, bytesRead);
    if (image) {
      try {
        const { width, height } = imageSize(bytes);
        if (width * height <= 40_000_000) return { kind: "image", src: `data:${image};base64,${bytes.toString("base64")}` };
      } catch { /* The extension alone does not establish the format. */ }
      return { kind: "unsupported" };
    }
    const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
    if (encoding === "utf-8" && bytes.includes(0)) return { kind: "unsupported" };
    try {
      const truncated = size > bytesRead;
      return { kind: "text", content: new TextDecoder(encoding, { fatal: true }).decode(bytes, { stream: truncated }), truncated };
    } catch { return { kind: "unsupported" }; }
  } finally { await handle.close(); }
}
