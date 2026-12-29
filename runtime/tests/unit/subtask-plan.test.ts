import assert from "node:assert/strict";
import { test } from "node:test";
import { SubtaskPlanSchema } from "../../src/index.ts";
import { assertRefused, newSubtask, taskId } from "./support.ts";

test("a plan holds each subtask with what it depends on, in any order", () => {
  // 1 first, then 2 and 3 side by side, then 4. This is a hybrid plan.
  const plan = [newSubtask(4, [2, 3]), newSubtask(3, [1]), newSubtask(2, [1]), newSubtask(1)];
  assert.deepEqual(SubtaskPlanSchema.parse(plan), plan);
  assert.ok(Object.isFrozen(SubtaskPlanSchema.parse(plan)));
});

test("a plan without subtasks is refused", () => {
  assertRefused(SubtaskPlanSchema, [], "");
});

test("a plan with a malformed subtask is refused", () => {
  const plan = [newSubtask(1), { ...newSubtask(2), status: "done" }];
  assertRefused(SubtaskPlanSchema, plan, "1.status");
});

test("a plan with two subtasks of the same ID is refused", () => {
  assertRefused(SubtaskPlanSchema, [newSubtask(1), newSubtask(2), newSubtask(1)], "2.id");
});

test("a plan with subtasks of two tasks is refused", () => {
  const plan = [newSubtask(1), { ...newSubtask(2), taskId: taskId(2) }];
  assertRefused(SubtaskPlanSchema, plan, "1.taskId");
});

test("a plan that depends on a subtask outside the plan is refused", () => {
  assertRefused(SubtaskPlanSchema, [newSubtask(1), newSubtask(2, [1, 9])], "1.dependsOn.1");
});

test("a plan that waits in a circle is refused, and the message names the circle", () => {
  // 2 -> 3 -> 4 -> 2 is the circle. 1 is before it and 5 only waits for it.
  const plan = [newSubtask(5, [4]), newSubtask(1), newSubtask(2, [1, 4]), newSubtask(3, [2]),
    newSubtask(4, [3])];
  const result = SubtaskPlanSchema.safeParse(plan);
  assert.equal(result.success, false);
  assert.equal(result.error.issues.length, 1);
  const named = [...result.error.issues[0]!.message.matchAll(/(\d)(?= |$)/g)].map((m) => m[1]);
  assert.deepEqual(new Set(named), new Set(["2", "3", "4"]));
});

test("a long plan is checked without running out of stack", () => {
  const plan = Array.from({ length: 5000 }, (_, i) => newSubtask(i + 1, i === 0 ? [] : [i]));
  assert.ok(SubtaskPlanSchema.safeParse(plan).success);
  const circle = [newSubtask(1, [5000]), ...plan.slice(1)];
  assert.equal(SubtaskPlanSchema.safeParse(circle).success, false);
});
