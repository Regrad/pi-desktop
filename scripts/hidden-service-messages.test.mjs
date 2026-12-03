import test from "node:test";
import assert from "node:assert/strict";
import { buildTranscriptDisplay as build } from "../src/chat-transcript.ts";

const item = (role, extra = {}) => ({ kind: "message", sourceIndex: 0, message: { role, ...extra } });

test("hidden service messages never enter transcript rows or virtual layout", () => {
  const user = item("user", { content: "Continue" });
  const answer = item("assistant", { content: "Answer" });
  const hidden = ["desktop_goal_state", "desktop_plan_state", "desktop_goal_continuation", "desktop_plan_continuation", "other"]
    .map(customType => item("custom", { customType, display: false, content: "service state" }));
  assert.deepEqual(build([user, ...hidden, answer]), build([user, answer]));
});

test("visible custom messages remain visible and hidden service messages do not split tool folds", () => {
  const visible = item("custom", { display: true, content: "Notice" });
  assert.equal(build([visible])[0].item, visible);
  const tool = item("toolResult"), answer = item("assistant");
  const hidden = item("custom", { display: false });
  assert.deepEqual(build([tool, hidden, answer]), build([tool, answer]));
});
