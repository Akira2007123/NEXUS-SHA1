import assert from "node:assert/strict";
import { test } from "node:test";
import { createTask, TaskSchema, TaskStatusSchema } from "../../src/index.ts";
import {
  assertRefused, at, cancellation, failure, newTask, request, taskId, without,
} from "./support.ts";

const STATUSES = ["created", "validating", "planning", "queued", "running", "waiting_approval",
  "blocked", "succeeded", "failed", "cancelled"];

/** A valid task in each status, written out by hand, without the lifecycle functions. */
const base = { ...newTask(), updatedAt: at(9) };
const started = { ...base, startedAt: at(5) };
const VALID: Record<string, object> = {
  created: { ...base, status: "created" },
  validating: { ...base, status: "validating" },
  planning: { ...base, status: "planning" },
  queued: { ...base, status: "queued" },
  running: { ...started, status: "running" },
  waiting_approval: { ...started, status: "waiting_approval", resumeStatus: "running" },
  blocked: { ...base, status: "blocked", resumeStatus: "queued" },
  succeeded: { ...started, status: "succeeded", finishedAt: at(9) },
  failed: { ...base, status: "failed", finishedAt: at(9), failure },
  cancelled: { ...base, status: "cancelled", finishedAt: at(9), cancellation },
};

test("the task statuses are the ten agreed ones", () => {
  assert.deepEqual(TaskStatusSchema.options, STATUSES);
  for (const status of STATUSES) assert.equal(TaskStatusSchema.parse(status), status);
});

test("an unknown task status is refused", () => {
  // "pending" and "ready" are statuses of a subtask, not of a task.
  for (const status of ["", "Running", "pending", "ready", "retrying", null, undefined, 1]) {
    assertRefused(TaskStatusSchema, status, "");
  }
});

test("a new task is created, sequential, and keeps the request", () => {
  assert.deepEqual(createTask({ id: taskId(), request: request(), at: at(3) }), {
    id: taskId(),
    request: request(),
    executionMode: "sequential",
    status: "created",
    createdAt: at(3),
    updatedAt: at(3),
  });
});

test("a new task takes the execution mode of the request", () => {
  for (const executionMode of ["sequential", "parallel", "hybrid"] as const) {
    const task = createTask({ id: taskId(), request: request({ executionMode }), at: at(0) });
    assert.equal(task.executionMode, executionMode);
  }
});

test("a task that tries an ended task again is a new task that names the old one", () => {
  const task = createTask({ id: taskId(2), request: request(), retryOf: taskId(1), at: at(0) });
  assert.equal(task.retryOf, taskId(1));
  assert.equal(task.status, "created");
  assertRefused(TaskSchema, { ...newTask(), retryOf: newTask().id }, "retryOf");
});

for (const status of STATUSES) {
  test(`a ${status} task with the fields of that status is accepted`, () => {
    assert.deepEqual(TaskSchema.parse(VALID[status]), VALID[status]);
  });
}

test("a task is the same after it was saved as JSON and read back", () => {
  for (const task of Object.values(VALID)) {
    const read = TaskSchema.parse(JSON.parse(JSON.stringify(task)));
    assert.deepStrictEqual(read, TaskSchema.parse(task));
  }
});

test("a task without a required field is refused", () => {
  for (const field of ["id", "request", "executionMode", "status", "createdAt", "updatedAt"]) {
    assertRefused(TaskSchema, without(newTask(), field), field);
  }
});

test("a task with a malformed field is refused", () => {
  assertRefused(TaskSchema, { ...newTask(), id: "subtask_1" }, "id");
  assertRefused(TaskSchema, { ...newTask(), status: "done" }, "status");
  assertRefused(TaskSchema, { ...newTask(), executionMode: "serial" }, "executionMode");
  assertRefused(TaskSchema, { ...newTask(), createdAt: "now" }, "createdAt");
  assertRefused(TaskSchema, { ...newTask(), request: { objective: "x" } }, "request.id");
  assertRefused(TaskSchema, { ...newTask(), progress: 50 }, "");
});

test("an ended task needs the time it ended, and no other task has one", () => {
  for (const [status, task] of Object.entries(VALID)) {
    const ended = ["succeeded", "failed", "cancelled"].includes(status);
    const wrong = ended ? without(task, "finishedAt") : { ...task, finishedAt: at(9) };
    assertRefused(TaskSchema, wrong, "finishedAt");
  }
});

test("a failed task needs a failure, and no other task has one", () => {
  for (const [status, task] of Object.entries(VALID)) {
    const wrong = status === "failed" ? without(task, "failure") : { ...task, failure };
    assertRefused(TaskSchema, wrong, "failure");
  }
  for (const [change, path] of [
    [{ code: "Oh no" }, "failure.code"],
    [{ message: " " }, "failure.message"],
    [{ stack: "x" }, "failure"],
  ] as const) {
    assertRefused(TaskSchema, { ...VALID.failed, failure: { ...failure, ...change } }, path);
  }
});

test("a cancelled task needs a cancellation, and no other task has one", () => {
  for (const [status, task] of Object.entries(VALID)) {
    const needed = status === "cancelled";
    const wrong = needed ? without(task, "cancellation") : { ...task, cancellation };
    assertRefused(TaskSchema, wrong, "cancellation");
  }
  for (const [change, path] of [
    [{ requestedBy: "somebody" }, "cancellation.requestedBy"],
    [{ reason: "" }, "cancellation.reason"],
    [{ at: at(9) }, "cancellation"],
  ] as const) {
    const wrong = { ...VALID.cancelled, cancellation: { ...cancellation, ...change } };
    assertRefused(TaskSchema, wrong, path);
  }
});

test("a paused task needs the status to go back to, and no other task has one", () => {
  for (const [status, task] of Object.entries(VALID)) {
    const paused = ["waiting_approval", "blocked"].includes(status);
    const wrong = paused ? without(task, "resumeStatus") : { ...task, resumeStatus: "planning" };
    assertRefused(TaskSchema, wrong, "resumeStatus");
  }
});

test("a task can only go back to a status that it could have paused in", () => {
  const allowed = {
    waiting_approval: ["planning", "running"],
    blocked: ["planning", "queued", "running"],
  };
  for (const [status, resumeStatuses] of Object.entries(allowed)) {
    for (const resumeStatus of STATUSES) {
      const task = { ...(resumeStatus === "running" ? started : base), status, resumeStatus };
      if (resumeStatuses.includes(resumeStatus)) assert.ok(TaskSchema.safeParse(task).success);
      else assertRefused(TaskSchema, task, "resumeStatus");
    }
  }
});

test("a task has a start time from the moment it runs, and not before", () => {
  for (const status of ["running", "waiting_approval", "succeeded"]) {
    assertRefused(TaskSchema, without(VALID[status]!, "startedAt"), "startedAt");
  }
  for (const status of ["created", "validating", "planning", "queued", "blocked"]) {
    assertRefused(TaskSchema, { ...VALID[status], startedAt: at(5) }, "startedAt");
  }
  for (const status of ["failed", "cancelled"]) {
    assert.ok(TaskSchema.safeParse({ ...VALID[status], startedAt: at(5) }).success);
  }
});

test("the times of a task must be in order", () => {
  assertRefused(TaskSchema, { ...newTask(), createdAt: at(1), updatedAt: at(0) }, "updatedAt");
  assertRefused(TaskSchema, { ...VALID.running, createdAt: at(6) }, "startedAt");
  assertRefused(TaskSchema, { ...VALID.succeeded, finishedAt: at(4) }, "finishedAt");
  assertRefused(TaskSchema, { ...VALID.succeeded, finishedAt: at(10) }, "updatedAt");
});

test("a task cannot be changed directly", () => {
  assert.throws(() => Object.assign(newTask(), { status: "succeeded" }), TypeError);
  assert.throws(() => Object.assign(newTask().request, { objective: "other" }), TypeError);
});
