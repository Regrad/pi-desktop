import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import path from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const app = process.env.PI_TEST_APP_ROOT || process.cwd();
const { createWorktree, discardNewWorktree, previewWorkspaceFile, searchWorkspaceFiles, worktreeOptions } =
  await import(pathToFileURL(path.join(app, "dist-electron/electron/workspace-tools.js")).href);
const { forkChatSession, readSessionPreview } = await import(pathToFileURL(path.join(app, "dist-electron/electron/session-read.js")).href);
const run = promisify(execFile);

async function fixture(t) {
  const root = await realpath(process.platform === "win32" ? "C:/AI_Temp" : tmpdir());
  const directory = await mkdtemp(path.join(root, "pi-workspace-test-"));
  t.after(async () => {
    assert.ok(path.relative(root, directory).startsWith("pi-workspace-test-"));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return directory;
}

test("Git worktree starts from the selected ref, keeps a nested project root and preserves dirty work", async t => {
  const directory = await fixture(t), repo = path.join(directory, "repo"), data = path.join(directory, "data");
  const project = path.join(repo, "module");
  await mkdir(project, { recursive: true });
  const git = async (...args) => (await run("git", args, { cwd: repo, windowsHide: true })).stdout.trim();
  await git("init", "-b", "main");
  await git("config", "user.name", "Fixture");
  await git("config", "user.email", "fixture@example.invalid");
  await git("config", "commit.gpgsign", "false");
  await git("config", "core.autocrlf", "false");
  const file = path.join(project, "readme.txt");
  await writeFile(file, "base\n");
  await git("add", "--", "module/readme.txt");
  await git("commit", "-m", "Base");
  await git("switch", "-c", "experiment/base");
  await writeFile(file, "selected branch\n");
  await git("commit", "-am", "Experiment base");
  await git("switch", "main");
  await writeFile(file, "uncommitted work\n");
  assert.deepEqual(await worktreeOptions(project), { branches: ["experiment/base", "main"], currentBranch: "main" });
  await assert.rejects(createWorktree(project, data, "invalid", "--bad-ref"));
  const tree = await createWorktree(project, data, "chat-one", "experiment/base");
  assert.equal(tree.path, path.join(tree.root, "module"));
  assert.equal(tree.branch, "pi-desktop/chat-one");
  assert.equal(await readFile(path.join(tree.path, "readme.txt"), "utf8"), "selected branch\n");
  assert.equal(await readFile(file, "utf8"), "uncommitted work\n");
  assert.equal(await git("branch", "--show-current"), "main");
  assert.deepEqual((await searchWorkspaceFiles([tree.path], "readme")).map(item => item.path), [path.join(tree.path, "readme.txt")]);
  await discardNewWorktree(project, tree);
  assert.doesNotMatch(await git("worktree", "list"), /chat-one/);
});

test("file search scopes results to project roots and previews never follow a junction out of scope", async t => {
  const directory = await fixture(t), root = path.join(directory, "project"), outside = path.join(directory, "outside");
  await Promise.all([mkdir(root), mkdir(outside)]);
  const source = path.join(root, "пример.ps1"), secret = path.join(outside, "secret.txt");
  await writeFile(source, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Привет\r\n", "utf16le")]));
  await writeFile(secret, "external\n");
  await symlink(outside, path.join(root, "link"), process.platform === "win32" ? "junction" : "dir");
  assert.deepEqual(await searchWorkspaceFiles([root], "пример"), [{ root, path: source, relativePath: "пример.ps1" }]);
  assert.deepEqual(await previewWorkspaceFile([root], source), { kind: "text", content: "Привет\r\n", truncated: false });
  await assert.rejects(previewWorkspaceFile([root], secret));
  await assert.rejects(previewWorkspaceFile([root], path.join(root, "link", "secret.txt")));
});

test("forks cut history at the selected answer and reopen separately without modifying the source file", async t => {
  const folder = await fixture(t), now = new Date().toISOString();
  const source = path.join(folder, "source.jsonl"), target = path.join(folder, "copied", "branch.jsonl");
  const entries = [
    { type: "session", version: 3, id: "source", timestamp: now, cwd: folder },
    { type: "message", id: "a", parentId: null, timestamp: now, message: { role: "user", content: "First prompt", timestamp: 1 } },
    { type: "message", id: "b", parentId: "a", timestamp: now, message: { role: "assistant", content: [{ type: "text", text: "First reply" }], timestamp: 2 } },
    { type: "message", id: "c", parentId: "b", timestamp: now, message: { role: "user", content: "Later prompt", timestamp: 3 } },
  ];
  const original = entries.map(value => JSON.stringify(value)).join("\n") + "\n";
  await writeFile(source, original);
  await forkChatSession(source, folder, "b", target, "new-chat");
  const branch = await readSessionPreview(target, folder, path.dirname(target));
  assert.deepEqual(branch.historyTargets.map(item => item.entryId), ["a", "b"]);
  assert.equal(branch.messages.length, 2);
  assert.equal(JSON.parse((await readFile(target, "utf8")).split("\n")[0]).id, "new-chat");
  assert.equal(await readFile(source, "utf8"), original);
  await assert.rejects(forkChatSession(source, folder, "missing", path.join(folder, "bad.jsonl"), "invalid"));
});
