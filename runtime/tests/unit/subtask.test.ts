import assert from "node:assert/strict";
import { test } from "node:test";
import { createSubtask, SubtaskSchema, SubtaskStatusSchema } from "../../src/index.ts";
import {
  agentId, assertRefused, at, cancellation, failure, newSubtask, subtaskId, taskId, without,
} from "./support.ts";

const STATUSES = ["pending", "ready", "running", "waiting_approval", "succeeded", "failed",
  "blocked", "cancelled"];

/** A valid subtask in each status, written out by hand, without the lifecycle functions. */
const base = { ...newSubtask(), updatedAt: at(9) };
const started = { ...base, startedAt: at(5), attempts: 1 };
const VALID: Record<string, object> = {
  pending: { ...base, status: "pending" },
  ready: { ...base, status: "ready" },
  running: { ...started, status: "running" },
  waiting_approval: { ...base, status: "waiting_approval", resumeStatus: "ready" },
  succeeded: { ...started, status: "succeeded", finishedAt: at(9) },
  failed: { ...started, status: "failed", finishedAt: at(9), failure },
  blocked: { ...base, status: "blocked", resumeStatus: "pending" },
  cancelled: { ...base, status: "cancelled", finishedAt: at(9), cancellation },
};

test("the subtask statuses are the eight agreed ones", () => {
  assert.deepEqual(SubtaskStatusSchema.options, STATUSES);
  for (const status of STATUSES) assert.equal(SubtaskStatusSchema.parse(status), status);
});

test("an unknown subtask status is refused", () => {
  // The first four are statuses of a task, not of a subtask.
  for (const status of ["created", "validating", "planning", "queued", "", "Ready", null, 1]) {
    assertRefused(SubtaskStatusSchema, status, "");
  }
});

test("a new subtask is pending, was never started, and names what it depends on", () => {
  const subtask = createSubtask({
    id: subtaskId(3),
    taskId: taskId(),
    agentId: agentId("test-engineer"),
    instructions: "Run the tests",
    dependsOn: [subtaskId(1), subtaskId(2)],
    at: at(4),
  });
  assert.deepEqual(subtask, {
    id: subtaskId(3),
    taskId: taskId(),
    agentId: "test-engineer",
    instructions: "Run the tests",
    dependsOn: [subtaskId(1), subtaskId(2)],
    attempts: 0,
    status: "pending",
    createdAt: at(4),
    updatedAt: at(4),
  });
});

for (const status of STATUSES) {
  test(`a ${status} subtask with the fields of that status is accepted`, () => {
    assert.deepEqual(SubtaskSchema.parse(VALID[status]), VALID[status]);
  });
}

test("a subtask without a required field is refused", () => {
  for (const field of ["id", "taskId", "agentId", "instructions", "dependsOn", "attempts",
    "status", "createdAt", "updatedAt"]) {
    assertRefused(SubtaskSchema, without(newSubtask(), field), field);
  }
});

test("a subtask with a malformed field is refused", () => {
  assertRefused(SubtaskSchema, { ...newSubtask(), taskId: subtaskId() }, "taskId");
  assertRefused(SubtaskSchema, { ...newSubtask(), agentId: "NEXUS Core" }, "agentId");
  assertRefused(SubtaskSchema, { ...newSubtask(), instructions: "" }, "instructions");
  assertRefused(SubtaskSchema, { ...newSubtask(), status: "queued" }, "status");
  assertRefused(SubtaskSchema, { ...newSubtask(), attempts: -1 }, "attempts");
  assertRefused(SubtaskSchema, { ...VALID.running, attempts: 1.5 }, "attempts");
  assertRefused(SubtaskSchema, { ...newSubtask(), dependson: [] }, "");
});

test("a subtask cannot depend on something that is not a subtask, on itself, or twice", () => {
  const subtask = newSubtask(1);
  for (const [dependsOn, path] of [
    [[taskId()], "dependsOn.0"],
    [[subtaskId(2), subtaskId(1)], "dependsOn.1"],
    [[subtaskId(2), subtaskId(2)], "dependsOn.1"],
  ] as const) {
    assertRefused(SubtaskSchema, { ...subtask, dependsOn }, path);
  }
});

test("an ended subtask needs the time and the reason it ended, and no other has them", () => {
  for (const [status, subtask] of Object.entries(VALID)) {
    const ended = ["succeeded", "failed", "cancelled"].includes(status);
    for (const [field, value, needed] of [
      ["finishedAt", at(9), ended],
      ["failure", failure, status === "failed"],
      ["cancellation", cancellation, status === "cancelled"],
    ] as const) {
      const wrong = needed ? without(subtask, field) : { ...subtask, [field]: value };
      assertRefused(SubtaskSchema, wrong, field);
    }
  }
});

test("a paused subtask needs the status to go back to, and no other has one", () => {
  for (const [status, subtask] of Object.entries(VALID)) {
    const paused = ["waiting_approval", "blocked"].includes(status);
    const wrong = paused ? without(subtask, "resumeStatus") : { ...subtask, resumeStatus: "ready" };
    assertRefused(SubtaskSchema, wrong, "resumeStatus");
  }
});

test("a subtask can only go back to a status that it could have paused in", () => {
  // A pending subtask still waits for others, so it has nothing to approve yet.
  const allowed = {
    waiting_approval: ["ready", "running"],
    blocked: ["pending", "ready", "running"],
  };
  for (const [status, resumeStatuses] of Object.entries(allowed)) {
    for (const resumeStatus of STATUSES) {
      const subtask = { ...(resumeStatus === "running" ? started : base), status, resumeStatus };
      if (!resumeStatuses.includes(resumeStatus)) {
        assertRefused(SubtaskSchema, subtask, "resumeStatus");
      } else assert.ok(SubtaskSchema.safeParse(subtask).success);
    }
  }
});

test("a subtask counts its attempts from the moment it runs, and not before", () => {
  assertRefused(SubtaskSchema, without(VALID.running!, "startedAt"), "startedAt");
  assertRefused(SubtaskSchema, { ...VALID.running, attempts: 0 }, "attempts");
  assertRefused(SubtaskSchema, { ...VALID.ready, attempts: 1 }, "attempts");
  assertRefused(SubtaskSchema, { ...VALID.pending, startedAt: at(5), attempts: 1 }, "startedAt");
  assertRefused(SubtaskSchema, { ...VALID.blocked, startedAt: at(5), attempts: 1 }, "startedAt");
  // Ready again after a failed attempt.
  assert.ok(SubtaskSchema.safeParse({ ...VALID.ready, startedAt: at(5), attempts: 1 }).success);
});

test("the times of a subtask must be in order", () => {
  assertRefused(SubtaskSchema, { ...newSubtask(), createdAt: at(1) }, "updatedAt");
  assertRefused(SubtaskSchema, { ...VALID.succeeded, finishedAt: at(4) }, "finishedAt");
});

test("a subtask cannot be changed directly", () => {
  const subtask = newSubtask(3, [1]);
  assert.throws(() => Object.assign(subtask, { status: "succeeded" }), TypeError);
  assert.throws(() => (subtask.dependsOn as unknown as string[]).push("x"), TypeError);
});
