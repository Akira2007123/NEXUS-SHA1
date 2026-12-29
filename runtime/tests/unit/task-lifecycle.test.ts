import assert from "node:assert/strict";
import { test } from "node:test";
import {
  InvalidTransitionError,
  isTerminalStatus,
  nextTaskStatuses,
  TaskSchema,
  TaskStatusSchema,
  transitionTask,
  type Task,
  type TaskStatus,
  type TaskTransition,
} from "../../src/index.ts";
import { at, cancellation, failure, newTask, taskId } from "./support.ts";

/** Fills in what a transition to `status` needs. */
const to = (status: TaskStatus): TaskTransition => {
  if (status === "failed") return { to: status, failure };
  if (status === "cancelled") return { to: status, cancellation };
  return { to: status };
};

/** Takes a new task through the given statuses, one second for each step. */
const walk = (...path: TaskStatus[]): Task =>
  path.reduce((task, status, i) => transitionTask(task, to(status), at(i + 1)), newTask());

const TO_PLANNING = ["validating", "planning"] as const;
const TO_RUNNING = [...TO_PLANNING, "queued", "running"] as const;

/**
 * The agreed rules: how to get into a status, and every status that may follow. Whatever is
 * not listed must be refused. This is written by hand and does not use the runtime's table.
 */
const RULES: { path: TaskStatus[]; next: TaskStatus[] }[] = [
  { path: [], next: ["validating", "cancelled"] },
  { path: ["validating"], next: ["planning", "failed", "cancelled"] },
  { path: [...TO_PLANNING],
    next: ["queued", "waiting_approval", "blocked", "failed", "cancelled"] },
  { path: [...TO_PLANNING, "queued"], next: ["running", "blocked", "failed", "cancelled"] },
  { path: [...TO_RUNNING],
    next: ["succeeded", "waiting_approval", "blocked", "failed", "cancelled"] },
  { path: [...TO_PLANNING, "waiting_approval"], next: ["planning", "failed", "cancelled"] },
  { path: [...TO_RUNNING, "waiting_approval"], next: ["running", "failed", "cancelled"] },
  { path: [...TO_PLANNING, "blocked"], next: ["planning", "failed", "cancelled"] },
  { path: [...TO_PLANNING, "queued", "blocked"], next: ["queued", "failed", "cancelled"] },
  { path: [...TO_RUNNING, "blocked"], next: ["running", "failed", "cancelled"] },
  { path: [...TO_RUNNING, "succeeded"], next: [] },
  { path: [...TO_RUNNING, "failed"], next: [] },
  { path: ["cancelled"], next: [] },
];

for (const { path, next } of RULES) {
  const name = ["created", ...path].join(" > ");
  test(`${name}: only ${next.join(", ") || "nothing"} may follow`, () => {
    const task = walk(...path);
    for (const status of TaskStatusSchema.options) {
      if (next.includes(status)) {
        assert.equal(transitionTask(task, to(status), at(20)).status, status);
      } else {
        assert.throws(() => transitionTask(task, to(status), at(20)), InvalidTransitionError,
          `${name} > ${status} was accepted`);
      }
    }
    assert.deepEqual(new Set(nextTaskStatuses(task)), new Set(next));
  });
}

test("the rules above cover every status", () => {
  const covered = RULES.map(({ path }) => path.at(-1) ?? "created");
  assert.deepEqual(new Set(covered), new Set(TaskStatusSchema.options));
});

test("a task goes from created to succeeded, and each time is recorded once", () => {
  assert.deepEqual(walk(...TO_RUNNING, "succeeded"), {
    ...newTask(),
    status: "succeeded",
    startedAt: at(4),
    finishedAt: at(5),
    updatedAt: at(5),
  });
});

test("a pause remembers where the task was, and going on forgets it", () => {
  const waiting = walk(...TO_RUNNING, "waiting_approval");
  assert.ok(waiting.resumeStatus);
  const running = transitionTask(waiting, { to: waiting.resumeStatus }, at(8));
  assert.equal(running.status, "running");
  assert.equal("resumeStatus" in running, false);
  assert.equal(running.startedAt, at(4));
});

test("approval of a plan does not start the task: it still has to be queued", () => {
  const waiting = walk(...TO_PLANNING, "waiting_approval");
  for (const status of ["queued", "running", "succeeded"] as const) {
    assert.throws(() => transitionTask(waiting, { to: status }, at(9)), InvalidTransitionError);
  }
});

test("a failed task says why and when", () => {
  const task = walk(...TO_RUNNING, "failed");
  assert.deepEqual(task.failure, failure);
  assert.equal(task.finishedAt, at(5));
  assert.equal(task.cancellation, undefined);
});

test("a cancelled task says who stopped it, and is not a failure", () => {
  const task = walk(...TO_RUNNING, "waiting_approval", "cancelled");
  assert.deepEqual(task.cancellation, cancellation);
  assert.equal(task.finishedAt, at(6));
  assert.equal(task.failure, undefined);
  assert.equal(task.resumeStatus, undefined);
});

test("the system can cancel too, and a reason for cancelling is optional", () => {
  const cancelled = transitionTask(
    newTask(),
    { to: "cancelled", cancellation: { requestedBy: "system" } },
    at(1),
  );
  assert.deepEqual(cancelled.cancellation, { requestedBy: "system" });
});

test("a failure or a cancellation without its details is refused, also without TypeScript", () => {
  for (const status of ["failed", "cancelled"]) {
    assert.throws(() => transitionTask(walk("validating"), { to: status } as never, at(9)), {
      name: "ZodError",
    });
  }
});

test("a status that does not exist is refused, also without TypeScript", () => {
  for (const status of ["done", "constructor", "", undefined]) {
    assert.throws(() => transitionTask(newTask(), { to: status } as never, at(9)),
      InvalidTransitionError);
  }
});

test("a time that is not a timestamp is refused, also without TypeScript", () => {
  for (const time of [undefined, null, "", 0, new Date(), "2020", "2026-01-01T09:00:00+07:00"]) {
    assert.throws(() => transitionTask(newTask(), { to: "validating" }, time as never), {
      name: "ZodError",
    });
  }
});

test("the rules cannot be changed through the lists that are given out", () => {
  (nextTaskStatuses(newTask()) as string[]).push("running");
  assert.throws(() => transitionTask(newTask(), { to: "running" }, at(1)), (error: unknown) => {
    assert.ok(error instanceof InvalidTransitionError);
    (error.allowed as string[]).push("running");
    return true;
  });
  assert.deepEqual(nextTaskStatuses(newTask()), ["validating", "cancelled"]);
});

test("a refused transition says what was tried, and leaves the task as it was", () => {
  const task = newTask();
  const before = structuredClone(task);
  assert.throws(() => transitionTask(task, { to: "running" }, at(1)), (error: unknown) => {
    assert.ok(error instanceof InvalidTransitionError);
    assert.equal(error.name, "InvalidTransitionError");
    assert.equal(error.entityId, taskId());
    assert.equal(error.from, "created");
    assert.equal(error.to, "running");
    assert.deepEqual(error.allowed, ["validating", "cancelled"]);
    assert.match(error.message, /task_\S+ cannot go from created to running/);
    return true;
  });
  assert.deepEqual(task, before);
});

test("a transition gives a new, valid task and leaves the old one as it was", () => {
  const before = newTask();
  const after = transitionTask(before, { to: "validating" }, at(1));
  assert.equal(before.status, "created");
  assert.equal(before.updatedAt, at(0));
  assert.deepEqual(TaskSchema.parse(after), after);
  assert.throws(() => Object.assign(after, { status: "succeeded" }), TypeError);
});

test("a clock that goes back does not make a task go back in time", () => {
  const task = walk(...TO_RUNNING);
  const ended = transitionTask(task, { to: "succeeded" }, at(2));
  assert.equal(ended.updatedAt, at(4));
  assert.equal(ended.finishedAt, at(4));
});

test("only succeeded, failed and cancelled end a task", () => {
  const terminal = TaskStatusSchema.options.filter(isTerminalStatus);
  assert.deepEqual(terminal, ["succeeded", "failed", "cancelled"]);
});
