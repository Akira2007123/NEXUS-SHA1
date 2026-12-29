import assert from "node:assert/strict";
import { test } from "node:test";
import {
  InvalidTransitionError,
  isTerminalStatus,
  nextSubtaskStatuses,
  SubtaskStatusSchema,
  transitionSubtask,
  type Subtask,
  type SubtaskStatus,
  type SubtaskTransition,
} from "../../src/index.ts";
import { at, cancellation, failure, newSubtask, subtaskId } from "./support.ts";

/** Fills in what a transition to `status` needs. */
const to = (status: SubtaskStatus): SubtaskTransition => {
  if (status === "failed") return { to: status, failure };
  if (status === "cancelled") return { to: status, cancellation };
  return { to: status };
};

/** Takes a new subtask through the given statuses, one second for each step. */
const walk = (...path: SubtaskStatus[]): Subtask =>
  path.reduce((step, status, i) => transitionSubtask(step, to(status), at(i + 1)), newSubtask());

/** The agreed rules, written by hand like those in task-lifecycle.test.ts. */
const RULES: { path: SubtaskStatus[]; next: SubtaskStatus[] }[] = [
  { path: [], next: ["ready", "blocked", "cancelled"] },
  { path: ["ready"], next: ["running", "waiting_approval", "blocked", "failed", "cancelled"] },
  { path: ["ready", "running"],
    next: ["ready", "succeeded", "waiting_approval", "blocked", "failed", "cancelled"] },
  { path: ["ready", "waiting_approval"], next: ["ready", "failed", "cancelled"] },
  { path: ["ready", "running", "waiting_approval"], next: ["running", "failed", "cancelled"] },
  { path: ["blocked"], next: ["pending", "failed", "cancelled"] },
  { path: ["ready", "blocked"], next: ["ready", "failed", "cancelled"] },
  { path: ["ready", "running", "blocked"], next: ["running", "failed", "cancelled"] },
  { path: ["ready", "running", "succeeded"], next: [] },
  { path: ["ready", "running", "failed"], next: [] },
  { path: ["cancelled"], next: [] },
];

for (const { path, next } of RULES) {
  const name = ["pending", ...path].join(" > ");
  test(`${name}: only ${next.join(", ") || "nothing"} may follow`, () => {
    const subtask = walk(...path);
    for (const status of SubtaskStatusSchema.options) {
      if (next.includes(status)) {
        assert.equal(transitionSubtask(subtask, to(status), at(20)).status, status);
      } else {
        assert.throws(() => transitionSubtask(subtask, to(status), at(20)), InvalidTransitionError,
          `${name} > ${status} was accepted`);
      }
    }
    assert.deepEqual(new Set(nextSubtaskStatuses(subtask)), new Set(next));
  });
}

test("the rules above cover every status", () => {
  const covered = RULES.map(({ path }) => path.at(-1) ?? "pending");
  assert.deepEqual(new Set(covered), new Set(SubtaskStatusSchema.options));
});

test("trying again goes back to ready, counts the attempts and keeps the first start", () => {
  const again = walk("ready", "running", "ready");
  assert.equal(again.attempts, 1);
  assert.equal(again.finishedAt, undefined);
  assert.equal(again.failure, undefined);
  const running = transitionSubtask(again, { to: "running" }, at(9));
  assert.equal(running.attempts, 2);
  assert.equal(running.startedAt, at(2));
});

test("a failed subtask has ended: it cannot be tried again", () => {
  const failed = walk("ready", "running", "failed");
  assert.ok(isTerminalStatus(failed.status));
  assert.throws(() => transitionSubtask(failed, { to: "ready" }, at(9)), InvalidTransitionError);
});

test("going on after a pause is not a new attempt", () => {
  for (const pause of ["waiting_approval", "blocked"] as const) {
    const paused = walk("ready", "running", pause);
    assert.ok(paused.resumeStatus);
    const running = transitionSubtask(paused, { to: paused.resumeStatus }, at(9));
    assert.equal(running.status, "running");
    assert.equal(running.attempts, 1);
  }
});

test("approval before the start does not count as an attempt", () => {
  const ready = walk("ready", "waiting_approval", "ready");
  assert.equal(ready.attempts, 0);
  assert.equal(ready.startedAt, undefined);
});

test("a subtask can be cancelled before it ever ran", () => {
  const subtask = walk("cancelled");
  assert.deepEqual(subtask.cancellation, cancellation);
  assert.equal(subtask.attempts, 0);
  assert.equal(subtask.finishedAt, at(1));
});

test("a refused transition names the subtask", () => {
  assert.throws(() => transitionSubtask(newSubtask(7), { to: "running" }, at(1)), {
    name: "InvalidTransitionError",
    entityId: subtaskId(7),
    from: "pending",
    to: "running",
  });
});
