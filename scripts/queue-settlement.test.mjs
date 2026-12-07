import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { setImmediate as nextTick } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { updatedPlan, canContinuePlan, isPlanComplete } from "../shared/plan.ts";
import { confirmedPlanRevision } from "../shared/plan-activity.ts";
import { settleGoal, goalPrompt } from "../shared/goal.ts";
import { canResumeRun } from "../shared/run-state.ts";
import { isPlanning, approvedPlanning, planningToolAllowed, settlePlanning } from "../shared/planning.ts";
import { accessLocked, accessTaskOpen, closeAccess } from "../shared/access.ts";

// Exercise the actual controller methods without Electron, inference or a build.
const source = readFileSync(new URL("../electron/pi-manager.ts", import.meta.url), "utf8");
const agentHelpers = readFileSync(new URL("../shared/chat-agents.ts", import.meta.url), "utf8")
  .replace('"./access.js"', JSON.stringify(new URL("../shared/access.ts", import.meta.url).href));
const { chatAgentWorkAllowed, sameAgentModel } = await import(`data:text/javascript,${encodeURIComponent(stripTypeScriptTypes(agentHelpers))}`);
function method(name, parameters, privateMethod = false, asynchronous = true) {
  const prefix = asynchronous ? "async " : "";
  const start = source.indexOf(`\n  ${privateMethod ? "private " : ""}${prefix}${name}(`);
  const begin = source.indexOf("> {", start) + 3;
  const end = source.indexOf("\n  }", begin);
  assert.ok(start >= 0 && begin > start && end > begin, name);
  const body = stripTypeScriptTypes(`${prefix}function invoke(${parameters}) {${source.slice(begin, end)}\n}`);
  const bindings = { updatedPlan, isPlanComplete, confirmedPlanRevision, settleGoal, randomUUID, canContinuePlan, goalPrompt,
    imageAttachmentPrompt: () => "", canResumeRun, isPlanning, approvedPlanning, planningToolAllowed, settlePlanning, accessLocked, accessTaskOpen, closeAccess,
    chatAgentWorkAllowed, sameAgentModel };
  return new Function(...Object.keys(bindings), `${body}; return invoke;`)(...Object.values(bindings));
}
const handle = method("handleEvent", "conversationId, event", true);
const launchStart = source.indexOf("\n  private launchGoal(");
const launchBody = source.indexOf("): void {", launchStart) + "): void {".length;
const launchEnd = source.indexOf("\n  }", launchBody);
assert.ok(launchStart >= 0 && launchBody > launchStart && launchEnd > launchBody);
const launchCode = stripTypeScriptTypes(`function launchGoal(conversationId, attachments = [], requestPlan = false, resumeBeforeQueue = false) {${source.slice(launchBody, launchEnd)}\n}`);
const launch = new Function("isPlanning", "approvedPlanning", "canContinuePlan", "accessLocked", `${launchCode}; return launchGoal;`)(isPlanning, approvedPlanning, canContinuePlan, accessLocked);
const exit = method("handleRuntimeExit", "conversationId, runtime, error", true);
const abort = method("abort", "conversationId");
const sendQueued = method("sendQueuedPrompt", "conversationId, promptId");
const sendNext = method("sendNextQueuedPrompt", "conversationId", true);
const compact = method("compactConversation", "conversationId, customInstructions");
const send = method("sendPrompt", "conversationId, message, attachments, behavior, expectedGoalId, historyEdit = false, requestPlan = false, expectedPlanRevision, resumeBeforeQueue = false");
const controlGoal = method("controlGoal", "conversationId, action");
const controlPlan = method("controlPlan", "conversationId, action");
const resume = method("resumeConversation", "conversationId");
const pausedWork = method("pausedWorkChanges", "conversationId, run", true, false);
const deliverAgentCompletion = method("deliverChatAgentCompletion", "id, notification, parentRun", true);

test("agent completion belongs to its chat and only continues its originating run", async () => {
  const notification = { sessionId: randomUUID(), provider: "local", model: "helper", status: "done", result: "Verified" };
  const sent = [];
  const runtime = { activeRun: { startedAt: "original" }, rpc: { request: async (method, payload) => sent.push({ method, payload }) } };
  const conversation = { provider: "local", model: "main", access: { mode: "full" }, agents: [notification] };
  let queued = [];
  const manager = { runtimes: new Map([["chat", runtime]]), planningTransitions: new Set(),
    store: { getConversation: () => conversation, getQueuedPrompts: () => queued } };
  await deliverAgentCompletion.call(manager, "chat", notification, "original");
  queued = [{}];
  await deliverAgentCompletion.call(manager, "chat", notification, "original");
  queued = [];
  await deliverAgentCompletion.call(manager, "chat", notification, "previous");
  runtime.activeRun.completedAt = "finished";
  await deliverAgentCompletion.call(manager, "chat", notification, "original");
  conversation.agents = [];
  await deliverAgentCompletion.call(manager, "chat", notification, "original");
  assert.deepEqual(sent.map(({ method, payload }) => [method, payload.continueTurn]), [
    ["desktop_chat_agent_result", true], ["desktop_chat_agent_result", false],
    ["desktop_chat_agent_result", false], ["desktop_chat_agent_result", false],
  ]);
});

test("terminal provider errors survive settlement and snapshot reload without an assistant body", async () => {
  const f = fixture(false);
  await f.event({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: "HTTP 500: backend unavailable", content: [] } });
  await f.settle();
  assert.equal(f.runtime.activeRun.error, "HTTP 500: backend unavailable");
  assert.equal(f.runtime.snapshot.run.error, f.runtime.activeRun.error);
  const event = f.events.find(item => item.event.type === "agent_settled").event;
  assert.equal(JSON.parse(JSON.stringify(event.run)).error, f.runtime.activeRun.error);
});

test("exhausted retry retains its final error even if Pi drops the failed response", async () => {
  const f = fixture(false);
  await f.event({ type: "auto_retry_end", success: false, finalError: "ECONNRESET" });
  await f.settle();
  assert.equal(f.runtime.activeRun.error, "ECONNRESET");
});

test("successful recovery and user Stop are not displayed as terminal failures", async () => {
  for (const stopped of [false, true]) {
    const f = fixture(false);
    await f.event({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: "Temporary failure" } });
    if (stopped) f.runtime.runAborted = true;
    else await f.answer("stop");
    await f.settle();
    assert.equal(f.runtime.activeRun.error, undefined);
  }
});

test("an active process exit is persisted, but an idle exit does not rewrite prior success", async () => {
  for (const error of [undefined, new Error("Pi exited with code 1")]) {
    const f = fixture(false);
    await exit.call(f.host, "chat", f.runtime, error);
    assert.match(f.runtime.activeRun.error, error ? /code 1/ : /неожиданно завершился/);
    assert.equal(f.runtime.snapshot.run.error, f.runtime.activeRun.error);
  }
  const idle = fixture(false);
  idle.runtime.activeRun.completedAt = new Date().toISOString();
  await exit.call(idle.host, "chat", idle.runtime);
  assert.equal(idle.runtime.activeRun.error, undefined);
  const stopped = fixture(false);
  stopped.runtime.runAborted = true;
  await exit.call(stopped.host, "chat", stopped.runtime, new Error("killed"));
  assert.equal(stopped.runtime.activeRun.error, undefined);
});

test("a missing provider error description still yields a visible failure", async () => {
  const f = fixture(false);
  await f.answer("error");
  await f.settle();
  assert.match(f.runtime.activeRun.error, /без описания/);
  const ui = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.match(ui, /!working && !requestPending && snapshot\?\.run\?\.error/);
  assert.match(ui, /className="run-error" role="alert"/);
  assert.match(ui, /\{snapshot\.run\.error\}/);
});

test("Stop during model discovery prevents the delayed request from starting", async () => {
  const f = fixture(false);
  f.runtime.snapshot.state.isStreaming = false;
  let release;
  f.host.getModelServers = () => new Promise(resolve => { release = resolve; });
  let started = false;
  f.host.ensureRuntime = async () => { started = true; return f.runtime; };
  const pending = send.call(f.host, "chat", "Work", []);
  await abort.call(f.host, "chat");
  release([]);
  await assert.rejects(pending, /отменена пользователем/);
  assert.equal(started, false);
});

function fixture(withWork = true) {
  const chat = { id: "chat", status: "working", access: { mode: "full" }, ...(withWork ? {
    plan: updatedPlan({ plan: [{ step: "Unfinished task", status: "in_progress" }], execution: "active" }),
    goal: { id: "goal", status: "active", progress: "working", steps: 1, maxSteps: 0, stalledSteps: 0 },
  } : {}) };
  let queue = [{ id: "one", message: "next task", attachments: [] }, { id: "two", message: "another task", attachments: [] }];
  const requests = [], events = [], launches = [];
  const oldAnswer = { role: "assistant", stopReason: "stop", content: "Previous completed answer" };
  const runtime = { snapshot: { messages: [oldAnswer], state: { isStreaming: true } }, liveTools: {},
    activeRun: { startedAt: new Date().toISOString() }, rpc: { async request(type) { requests.push(type); } } };
  const host = {
    async getModelServers() { return []; },
    startupEpochs: new Map(),
    invalidateStartup(id) { this.startupEpochs.set(id, (this.startupEpochs.get(id) ?? 0) + 1); },
    planningTransitions: new Set(), historyMutations: new Set(),
    runtimes: new Map([["chat", runtime]]), resumingRuns: new Set(), goalLaunching: new Set(), goalContinuationRequested: new Set(["chat"]),
    store: { getConversation: () => chat, getQueuedPrompts: () => queue, async saveConversationRun() {},
      // Settlement marks a finished run unread unless that chat is the open one.
      snapshot: () => ({ activeConversationId: "chat" }),
      async removeQueuedPrompt(_id, promptId) { queue = queue.filter(item => item.id !== promptId); return queue; } },
    async updateConversation(_id, patch) { Object.assign(chat, patch); },
    async refreshRuntimeSnapshot() { runtime.snapshot.state.isStreaming = false; },
    async refreshState() { return runtime.snapshot.state; },
    async inspectConversation() { return runtime.snapshot; },
    publish(_channel, payload) { events.push(payload); },
    syncQueuedPrompts() {}, async sendPrompt(...args) { requests.push(args); },
    launchGoal(id) { launches.push(id); },
  };
  host.sendNextQueuedPrompt = sendNext.bind(host);
  host.sendQueuedPrompt = sendQueued.bind(host);
  host.pausedWorkChanges = pausedWork.bind(host);
  return { host, chat, runtime, requests, events, launches, queue: () => queue,
    event: event => handle.call(host, "chat", event),
    answer: stopReason => handle.call(host, "chat", { type: "message_end", message: { role: "assistant", stopReason, content: "Answer" } }),
    settle: () => handle.call(host, "chat", { type: "agent_settled" }),
  };
}

test("settlement delivers the final file diff while its disk write is pending", async () => {
  const f = fixture(false);
  const diff = { additions: 2, deletions: 1, files: [{ path: "test.txt" }], incomplete: false };
  f.runtime.diffTracker = { endRun: () => diff };
  let releaseWrite;
  const diskWrite = new Promise(resolve => { releaseWrite = resolve; });
  let saved;
  f.host.store.saveConversationRun = async (_id, run) => {
    saved = run;
    await diskWrite;
  };
  const settled = f.settle();
  try {
    await nextTick();
    const event = f.events.find(({ event }) => event.type === "agent_settled")?.event;
    assert.deepEqual(event?.run.diff, diff);
    assert.deepEqual(saved?.diff, diff);
    assert.equal(typeof event?.run.durationMs, "number");
  } finally {
    releaseWrite();
    await settled;
  }
});

for (const launching of [false, true]) {
  test(`a text-only goal turn schedules its next step (launch still pending: ${launching})`, async () => {
    const f = fixture();
    for (const prompt of [...f.queue()]) await f.host.store.removeQueuedPrompt("chat", prompt.id);
    f.host.goalContinuationRequested.clear();
    // Reproduce the former dispatcher state for an autonomous text-only turn.
    f.runtime.goalContinuationTurn = true;
    f.runtime.goalToolCalls = 0;
    if (launching) f.host.goalLaunching.add("chat");
    await f.answer("stop");
    await f.settle();
    assert.equal(f.chat.goal.status, "active");
    assert.equal(f.chat.status, "idle");
    assert.deepEqual(f.launches, launching ? [] : ["chat"]);
    assert.equal(f.host.goalContinuationRequested.has("chat"), launching);
  });
}

test("queued user input takes priority after a text-only goal turn", async () => {
  const f = fixture();
  f.runtime.goalContinuationTurn = true;
  f.runtime.goalToolCalls = 0;
  await f.answer("stop");
  await f.settle();
  await nextTick();
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0][1], "next task");
  assert.deepEqual(f.launches, []);
});

test("real scheduler continues consecutive text-only turns until the goal is completed", async () => {
  const f = fixture();
  f.chat.plan = undefined;
  f.chat.status = "idle";
  f.runtime.snapshot.state.isStreaming = false;
  f.host.goalContinuationRequested.clear();
  for (const prompt of [...f.queue()]) await f.host.store.removeQueuedPrompt("chat", prompt.id);
  f.host.launchGoal = launch.bind(f.host);
  let turns = 0;
  f.host.sendPrompt = async () => {
    turns++;
    await f.event({ type: "agent_start" });
    f.runtime.goalContinuationTurn = true;
    f.runtime.goalToolCalls = 0;
    if (turns === 3) f.chat.goal.status = "complete";
    await f.answer("stop");
    await f.settle();
  };
  f.host.launchGoal("chat");
  const deadline = Date.now() + 1000;
  while ((turns < 3 || f.host.goalLaunching.size) && Date.now() < deadline)
    await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(turns, 3);
  assert.equal(f.chat.goal.status, "complete");
  assert.equal(f.host.goalLaunching.size, 0);
  assert.equal(f.host.goalContinuationRequested.size, 0);
});

test("real scheduler never restarts paused, blocked, completed or budget-limited goals", () => {
  for (const status of ["paused", "blocked", "complete", "budget_limited"]) {
    const f = fixture();
    f.chat.plan = undefined;
    f.chat.status = "idle";
    f.chat.goal.status = status;
    f.runtime.snapshot.state.isStreaming = false;
    f.host.store.getQueuedPrompts = () => [];
    launch.call(f.host, "chat");
    assert.equal(f.host.goalLaunching.size, 0, status);
    assert.deepEqual(f.requests, []);
  }
});

for (const reason of ["error", "aborted", "length", "toolUse", undefined]) {
  test(`interrupted run (${reason}) preserves queue and pauses unfinished work`, async () => {
    const f = fixture();
    await f.answer(reason);
    await f.settle();
    await nextTick();
    assert.equal(f.queue().length, 2);
    assert.deepEqual(f.requests, []);
    assert.deepEqual(f.launches, []);
    assert.equal(f.chat.plan.execution, "paused");
    assert.equal(f.chat.goal.status, "paused");
    assert.equal(f.host.goalContinuationRequested.size, 0);
  });
}

test("connection failure holds queue even without a checklist or goal", async () => {
  const f = fixture(false);
  await f.answer("error");
  await f.settle();
  assert.equal(f.queue().length, 2);
  assert.deepEqual(f.requests, []);
});

test("cancelling retry cannot mistake older projected success for completion", async () => {
  const f = fixture();
  await f.answer("error");
  // Pi omits failed attempts from projected history during auto-retry.
  f.runtime.snapshot.messages.splice(1);
  await f.event({ type: "auto_retry_end", success: false, finalError: "Retry cancelled" });
  await f.settle();
  assert.equal(f.queue().length, 2);
  assert.deepEqual(f.requests, []);
  assert.equal(f.chat.plan.execution, "paused");
});

test("successful retry sends only the oldest queued prompt, after final settlement", async () => {
  const f = fixture();
  await f.answer("error");
  await f.event({ type: "agent_start" });
  assert.equal(f.queue().length, 2);
  await f.answer("stop");
  await f.settle();
  await nextTick();
  assert.deepEqual(f.queue().map(item => item.id), ["two"]);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0][1], "next task");
  assert.equal(f.chat.plan.execution, "active");
});

test("manual compaction releases the oldest queued prompt after returning its idle snapshot", async () => {
  const runtime = {
    snapshot: { entries: [], compactions: [], state: { isStreaming: false, isCompacting: false } },
    rpc: { async request(type) {
      assert.equal(type, "compact");
      return { tokensBefore: 1200, estimatedTokensAfter: 400 };
    } },
  };
  const calls = [];
  const host = {
    runtimes: new Map([["chat", runtime]]),
    async ensureRuntime() { return runtime; },
    async refreshState() { return runtime.snapshot.state; },
    async refreshRuntimeSnapshot() {},
    applyEstimatedContextUsage() {},
    publish() {},
    store: {
      getQueuedPrompts: () => [{ id: "queued", message: "after compact", attachments: [] }],
      getCompactions: () => [],
    },
    async sendNextQueuedPrompt(id) { calls.push(id); },
  };
  const snapshot = await compact.call(host, "chat");
  assert.deepEqual(snapshot.state, { isStreaming: false, isCompacting: false });
  assert.deepEqual(calls, [], "Dispatch is deferred until the compact IPC can return its snapshot");
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(calls, ["chat"]);
});

test("Stop while a tool is running prevents queue dispatch, even after a successful assistant message", async () => {
  const f = fixture();
  await f.answer("stop");
  await abort.call(f.host, "chat");
  await f.settle();
  assert.equal(f.queue().length, 2);
  assert.deepEqual(f.requests, ["abort"]);
});

test("Stop while the final diff is being saved also retains queued prompts", async () => {
  const f = fixture();
  f.runtime.diffTracker = { endRun() { return { additions: 0, deletions: 0, files: [], incomplete: false }; } };
  let stopped = false;
  f.host.store.saveConversationRun = async (_id, run) => {
    if (run.diff && !stopped) {
      stopped = true;
      await abort.call(f.host, "chat");
    }
  };
  await f.answer("stop");
  await f.settle();
  assert.equal(f.queue().length, 2);
  assert.deepEqual(f.requests, ["abort"]);
});

test("unknown outcome never reuses a successful answer from an earlier run", async () => {
  const f = fixture();
  await f.event({ type: "agent_start" });
  await f.settle();
  assert.equal(f.queue().length, 2);
  assert.deepEqual(f.requests, []);
});

test("manual send remains available after failure and does not silently drain the rest", async () => {
  const f = fixture();
  await f.answer("error");
  await f.settle();
  await sendQueued.call(f.host, "chat", "one");
  assert.deepEqual(f.queue().map(item => item.id), ["two"]);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0][1], "next task");
});

test("manual goal resume can continue interrupted work ahead of the held queue", async () => {
  const f = fixture();
  await f.answer("error");
  await f.settle();
  f.chat.title = "Existing chat";
  f.host.historyMutations = new Set();
  f.host.ensureRuntime = async () => f.runtime;
  f.host.reloadPendingInstructions = async () => {};
  f.host.store.getConversationWorkspacePaths = async () => [];
  f.runtime.snapshot.extensionState = { activeTools: ["get_goal"] };
  f.runtime.diffTracker = { covers: () => true, async beginRun() {} };
  const launches = [];
  f.host.launchGoal = (...args) => launches.push(args);
  await controlGoal.call(f.host, "chat", "resume");
  assert.deepEqual(launches, [["chat", [], false, true]]);
  await send.call(f.host, "chat", "Continue", [], undefined, "goal");
  assert.deepEqual(f.requests, [], "Automatic continuation still respects the queue");
  await send.call(f.host, "chat", "Continue", [], undefined, "goal", false, false, undefined, true);
  assert.deepEqual(f.requests, ["desktop_goal_continue"]);
  assert.equal(f.queue().length, 2);
  assert.equal(f.runtime.runAborted, false);
  assert.equal(f.runtime.runStopReason, undefined);
});

test("a resumed goal confirms its active checklist in the worker start event", async () => {
  for (const scenario of [
    { execution: "active", status: "in_progress", working: true },
    { execution: "active", status: "pending", working: true }, // checklist saved by an older build
    { execution: "paused", status: "in_progress", working: false },
    { execution: "active", status: "waiting", working: false },
  ]) {
    const f = fixture();
    f.chat.title = "Existing chat";
    f.chat.status = "idle";
    const revision = f.chat.plan.revision;
    f.chat.plan = { ...f.chat.plan, execution: scenario.execution, steps: [
      { step: "Verify adapter binding", status: scenario.status },
    ] };
    f.host.store.getQueuedPrompts = () => [];
    f.host.store.getConversationWorkspacePaths = async () => [];
    f.host.ensureRuntime = async () => f.runtime;
    f.host.reloadPendingInstructions = async () => {};
    f.runtime.activeRun.completedAt = "previous turn";
    f.runtime.snapshot.state.isStreaming = false;
    f.runtime.snapshot.extensionState = { activeTools: ["get_goal", "update_checklist"] };
    f.runtime.diffTracker = { covers: () => true, async beginRun() {} };
    f.runtime.rpc.request = async type => {
      f.requests.push(type);
      assert.equal(f.runtime.snapshot.planWorkingRevision, undefined, "Startup must not look like live work");
      await f.event({ type: "agent_start" });
    };
    await send.call(f.host, "chat", "Continue", [], undefined, "goal");
    const expectedRevision = scenario.working ? revision + Number(scenario.status === "pending") : undefined;
    assert.deepEqual(f.requests, ["desktop_goal_continue"]);
    assert.equal(f.chat.plan.steps[0].status, scenario.working ? "in_progress" : scenario.status);
    assert.equal(f.runtime.snapshot.planWorkingRevision, expectedRevision);
    assert.equal(f.events.find(item => item.event.type === "agent_start").event.planWorkingRevision, expectedRevision);
    await f.answer("stop");
    await f.settle();
    assert.equal(f.runtime.snapshot.planWorkingRevision, undefined);
  }
});

test("manual checklist resume explicitly requests continuation ahead of a held queue", async () => {
  const f = fixture();
  delete f.chat.goal;
  await f.answer("error");
  await f.settle();
  const launches = [];
  f.host.launchGoal = (...args) => launches.push(args);
  await controlPlan.call(f.host, "chat", "resume");
  assert.deepEqual(launches, [["chat", [], false, true]]);
  assert.equal(f.queue().length, 2);
});

test("runtime exit pauses checklist, preserves queue and cannot schedule stale continuation", async () => {
  const f = fixture();
  await exit.call(f.host, "chat", f.runtime, new Error("connection lost"));
  assert.equal(f.chat.status, "error");
  assert.equal(f.chat.plan.execution, "paused");
  assert.equal(f.chat.goal.status, "paused");
  assert.equal(f.runtime.runAborted, true);
  assert.equal(f.queue().length, 2);
  assert.deepEqual(f.requests, []);
  assert.equal(f.host.goalContinuationRequested.size, 0);
  assert.equal(f.events.find(item => item.event.type === "desktop_run_state").event.stopped, true);
});

test("a clean process exit during work also exposes Continue without requiring an error event", async () => {
  const f = fixture(false);
  await exit.call(f.host, "chat", f.runtime);
  const event = f.events.find(item => item.event.type === "desktop_run_state").event;
  assert.equal(event.stopped, true);
  assert.equal(canResumeRun(event.run), true);
  assert.equal(f.events.some(item => item.event.type === "runtime_error"), false);
});

test("a failed run without queued prompts cannot launch an automatic continuation", async () => {
  const f = fixture();
  await f.host.store.removeQueuedPrompt("chat", "one");
  await f.host.store.removeQueuedPrompt("chat", "two");
  await f.answer("error");
  await f.settle();
  assert.deepEqual(f.launches, []);
});

for (const reason of ["error", "aborted"]) {
  test(`Continue after ${reason} restores only this run's paused work and retains the queue`, async () => {
    const f = fixture();
    await f.answer(reason);
    await f.settle();
    assert.equal(f.runtime.snapshot.run.interruption.planRevision, f.chat.plan.revision);
    assert.equal(f.runtime.snapshot.run.interruption.goalId, f.chat.goal.id);
    await resume.call(f.host, "chat");
    assert.equal(f.chat.plan.execution, "active");
    assert.equal(f.chat.goal.status, "active");
    assert.equal(f.queue().length, 2);
    assert.deepEqual(f.requests, [["chat", "Продолжить прерванную работу.", [], "resume"]]);
    assert.equal(f.host.resumingRuns.size, 0);
  });
}

test("Continue works without a checklist or goal and survives reopening the saved run", async () => {
  const f = fixture(false);
  await f.answer("error");
  await f.settle();
  const saved = JSON.parse(JSON.stringify(f.runtime.snapshot));
  f.host.runtimes.clear();
  f.host.inspectConversation = async () => saved;
  await resume.call(f.host, "chat");
  assert.equal(f.requests[0][3], "resume");
  assert.equal(f.queue().length, 2);
});

test("Continue cannot revive a separately edited checklist or replaced goal", async () => {
  const f = fixture();
  await f.answer("error");
  await f.settle();
  f.chat.plan = updatedPlan({ explanation: "User changed the plan", execution: "paused" }, f.chat.plan);
  f.chat.goal = { ...f.chat.goal, id: "new-goal", status: "paused" };
  await resume.call(f.host, "chat");
  assert.equal(f.chat.plan.execution, "paused");
  assert.equal(f.chat.goal.status, "paused");
});

test("Continue cannot revive a goal/checklist already paused before Stop", async () => {
  const f = fixture();
  f.chat.plan.execution = "paused";
  f.chat.goal.status = "paused";
  await abort.call(f.host, "chat");
  await f.settle();
  await resume.call(f.host, "chat");
  assert.equal(f.chat.plan.execution, "paused");
  assert.equal(f.chat.goal.status, "paused");
  assert.equal(f.requests.at(-1)[3], "resume");
});

test("failed resume restores the interruption marker and allows another attempt", async () => {
  const f = fixture();
  await f.answer("error");
  await f.settle();
  f.host.sendPrompt = async () => { throw Error("Cannot connect"); };
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(resume.call(f.host, "chat"), /Cannot connect/);
    assert.equal(f.chat.plan.execution, "paused");
    assert.equal(f.chat.goal.status, "paused");
    assert.equal(f.runtime.activeRun.interruption.planRevision, f.chat.plan.revision);
    assert.equal(canResumeRun(f.runtime.snapshot.run), true);
    assert.equal(f.host.resumingRuns.size, 0);
  }
});

test("a double click issues one continuation and settlement is awaited first", async () => {
  const f = fixture(false);
  await f.answer("error");
  await f.settle();
  let release;
  f.runtime.eventQueue = new Promise(resolve => { release = resolve; });
  const first = resume.call(f.host, "chat");
  const second = resume.call(f.host, "chat");
  assert.equal(f.requests.length, 0);
  release();
  await Promise.all([first, second]);
  assert.equal(f.requests.length, 1);
});

test("Continue rejects active and normally completed runs", async () => {
  const f = fixture();
  await assert.rejects(resume.call(f.host, "chat"), /Дождитесь остановки/);
  await f.answer("stop");
  // Keep the test idle rather than dispatching a pending queue.
  await f.host.store.removeQueuedPrompt("chat", "one");
  await f.host.store.removeQueuedPrompt("chat", "two");
  await f.settle();
  await assert.rejects(resume.call(f.host, "chat"), /Нет прерванной работы/);
});

test("actual resume dispatch uses dedicated RPC, retains history and does not send queued input", async () => {
  const f = fixture(false);
  await f.answer("error");
  await f.settle();
  const history = f.runtime.snapshot.messages;
  const contents = structuredClone(history);
  f.chat.title = "Existing chat";
  f.host.historyMutations = new Set();
  f.host.ensureRuntime = async () => f.runtime;
  f.host.reloadPendingInstructions = async () => {};
  f.host.store.getConversationWorkspacePaths = async () => [];
  f.runtime.diffTracker = { covers: () => true, async beginRun() {} };
  f.host.sendPrompt = send.bind(f.host);
  await resume.call(f.host, "chat");
  assert.deepEqual(f.requests, ["desktop_run_resume"]);
  assert.equal(f.queue().length, 2);
  assert.equal(f.runtime.snapshot.messages, history);
  assert.deepEqual(history, contents);
  assert.equal(f.runtime.activeRun.interruption, undefined);
});

test("Stop during resume preparation cancels dispatch and keeps a resumable paused run", async () => {
  const f = fixture();
  await f.answer("error");
  await f.settle();
  f.chat.title = "Existing chat";
  f.host.historyMutations = new Set();
  f.host.ensureRuntime = async () => f.runtime;
  f.host.reloadPendingInstructions = async () => {};
  f.host.store.getConversationWorkspacePaths = async () => [];
  f.runtime.diffTracker = { covers: () => true, async beginRun() { await abort.call(f.host, "chat"); } };
  f.host.sendPrompt = send.bind(f.host);
  await assert.rejects(resume.call(f.host, "chat"), /отменен[ао] пользователем/);
  assert.deepEqual(f.requests, ["abort"]);
  assert.equal(f.chat.plan.execution, "paused");
  assert.equal(f.chat.goal.status, "paused");
  assert.equal(f.runtime.activeRun.interruption.planRevision, f.chat.plan.revision);
  assert.equal(f.queue().length, 2);
  assert.equal(canResumeRun(f.runtime.snapshot.run), true);
});
