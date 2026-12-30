import assert from "node:assert/strict";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { ZodError } from "zod";
import {
  ConflictError, InvalidTransitionError, isTerminalStatus, LifecycleRuleError, nextSubtaskStatuses,
  nextTaskStatuses, SubtaskStatusSchema, TaskLifecycleService, TaskNotFoundError, TaskStatusSchema,
  transitionSubtask, transitionTask, type Subtask, type SubtaskRepository, type SubtaskStatus,
  type SubtaskTransition, type Task, type TaskId, type TaskRepository, type TaskStatus,
  type TaskTransition,
} from "../../src/index.ts";
import { at, cancellation, failure, newSubtask, newTask, subtaskId, taskId } from "./support.ts";

/** Keeps tasks or subtasks in memory, compares every field, and writes down every call. */
class Fake<T extends Task | Subtask> {
  readonly saved: Map<string, T>;
  readonly calls: string[];
  /** Runs at the last moment before `replace` compares, as if somebody else was faster. */
  interrupt = () => {};

  constructor(values: readonly T[], calls: string[]) {
    this.saved = new Map(values.map((value) => [value.id, value]));
    this.calls = calls;
  }

  async find(id: string): Promise<T | undefined> {
    this.calls.push(`find ${id}`);
    return this.saved.get(id);
  }

  async replace(current: T, next: T): Promise<void> {
    this.calls.push(`replace ${current.id}`);
    this.interrupt();
    if (!isDeepStrictEqual(this.saved.get(current.id), current)) {
      throw new ConflictError(current.id);
    }
    this.saved.set(next.id, next);
  }
}

class FakeTasks extends Fake<Task> implements TaskRepository {
  async add(): Promise<void> {
    assert.fail("add was called");
  }
}

class FakeSubtasks extends Fake<Subtask> implements SubtaskRepository {
  async addPlan(): Promise<void> {
    assert.fail("addPlan was called");
  }

  async listByTask(id: TaskId): Promise<readonly Subtask[]> {
    this.calls.push(`listByTask ${id}`);
    return [...this.saved.values()].filter((subtask) => subtask.taskId === id);
  }
}

const toTask = (to: TaskStatus): TaskTransition =>
  to === "failed" ? { to, failure } : to === "cancelled" ? { to, cancellation } : { to };
const toSubtask = (to: SubtaskStatus): SubtaskTransition =>
  to === "failed" ? { to, failure } : to === "cancelled" ? { to, cancellation } : { to };

/** A task that went through these statuses after `created`. */
const taskAfter = (...way: readonly TaskStatus[]) =>
  way.reduce((task, to) => transitionTask(task, toTask(to), at(1)), newTask());
/** The same for a subtask and `pending`. */
const subtaskAfter = (subtask: Subtask, ...way: readonly SubtaskStatus[]) =>
  way.reduce((one, to) => transitionSubtask(one, toSubtask(to), at(1)), subtask);

const PLANNING = ["validating", "planning"] as const;
const QUEUED = [...PLANNING, "queued"] as const;
const RUNNING = [...QUEUED, "running"] as const;
/** A way to every status of a task, and to every status that a pause can interrupt. */
const TASK_WAYS: readonly (readonly TaskStatus[])[] = [
  [], ["validating"], PLANNING, QUEUED, RUNNING,
  [...PLANNING, "waiting_approval"], [...RUNNING, "waiting_approval"],
  [...PLANNING, "blocked"], [...QUEUED, "blocked"], [...RUNNING, "blocked"],
  [...RUNNING, "succeeded"], [...RUNNING, "failed"], [...RUNNING, "cancelled"],
];
/** The same for a subtask. */
const SUBTASK_WAYS: readonly (readonly SubtaskStatus[])[] = [
  [], ["ready"], ["ready", "running"],
  ["ready", "waiting_approval"], ["ready", "running", "waiting_approval"],
  ["blocked"], ["ready", "blocked"], ["ready", "running", "blocked"],
  ["ready", "running", "succeeded"], ["ready", "running", "failed"], ["cancelled"],
];

/** A service with one task and its subtasks. Its clock gives the times 10, 20, 30, … */
function setUp(task: Task, ...subtasks: readonly Subtask[]) {
  const calls: string[] = [];
  const tasks = new FakeTasks([task], calls);
  const plan = new FakeSubtasks(subtasks, calls);
  let times = 0;
  const now = () => at(++times * 10);
  const service = new TaskLifecycleService({ tasks, subtasks: plan, now });
  return { service, tasks, subtasks: plan, calls, times: () => times };
}

/** Checks for a LifecycleRuleError about `id` whose message has all of `details`. */
const rule = (id: string, reason: LifecycleRuleError["reason"], ...details: string[]) =>
  (error: unknown) => {
    assert.ok(error instanceof LifecycleRuleError, `got ${error}`);
    assert.equal(error.name, "LifecycleRuleError");
    assert.deepEqual([error.entityId, error.reason], [id, reason]);
    for (const detail of [id, ...details]) assert.ok(error.message.includes(detail), error.message);
    return true;
  };

const conflict = (id: string) => (error: unknown) => {
  assert.ok(error instanceof ConflictError, `got ${error}`);
  assert.equal(error.entityId, id);
  return true;
};

const LIST = `listByTask ${taskId()}`;
const FIND = `find ${taskId()}`;
const SAVE_TASK = `replace ${taskId()}`;
const SAVE_SUBTASK = `replace ${subtaskId()}`;

test("a task goes from created to succeeded, with each change saved and returned", async () => {
  const done = subtaskAfter(newSubtask(), "ready", "running", "succeeded");
  const { service, tasks, subtasks, times } = setUp(newTask(), done);
  let task = newTask();
  for (const [index, to] of [...RUNNING, "succeeded" as const].entries()) {
    const expected = transitionTask(task, { to }, at((index + 1) * 10));
    task = await service.changeTask(task, { to });
    assert.deepEqual(task, expected);
    assert.equal(task.status, to);
    assert.ok(Object.isFrozen(task));
    assert.deepEqual([...tasks.saved.values()], [task]);
    assert.equal(times(), index + 1);
  }
  assert.deepEqual([...subtasks.saved.values()], [done]);
});

test("a subtask goes from pending to succeeded, with each change saved and returned", async () => {
  const running = taskAfter(...RUNNING);
  const { service, tasks, subtasks, times } = setUp(running, newSubtask(1), newSubtask(2));
  let subtask = newSubtask(1);
  for (const [index, to] of (["ready", "running", "succeeded"] as const).entries()) {
    const expected = transitionSubtask(subtask, { to }, at((index + 1) * 10));
    subtask = await service.changeSubtask(subtask, { to });
    assert.deepEqual(subtask, expected);
    assert.equal(subtask.status, to);
    assert.ok(Object.isFrozen(subtask));
    assert.deepEqual([...subtasks.saved.values()], [subtask, newSubtask(2)]);
    assert.equal(times(), index + 1);
  }
  assert.deepEqual([...tasks.saved.values()], [running]);
});

test("the table of a task decides, before anything is read", async () => {
  const done = subtaskAfter(newSubtask(), "ready", "running", "succeeded");
  const seen = new Set<TaskStatus>();
  for (const way of TASK_WAYS) {
    const task = taskAfter(...way);
    seen.add(task.status);
    for (const to of TaskStatusSchema.options) {
      const { service, tasks, calls } = setUp(task, done);
      const change = service.changeTask(task, toTask(to));
      if (nextTaskStatuses(task).includes(to)) {
        assert.equal((await change).status, to);
        const reads = to === "queued" || to === "succeeded" ? [LIST] : [];
        assert.deepEqual(calls, [...reads, SAVE_TASK]);
      } else {
        await assert.rejects(change, InvalidTransitionError);
        assert.deepEqual(calls, []);
        assert.deepEqual([...tasks.saved.values()], [task]);
      }
    }
  }
  assert.deepEqual(seen, new Set(TaskStatusSchema.options));
});

test("the table of a subtask decides, before anything is read", async () => {
  const seen = new Set<SubtaskStatus>();
  for (const way of SUBTASK_WAYS) {
    const subtask = subtaskAfter(newSubtask(), ...way);
    seen.add(subtask.status);
    for (const to of SubtaskStatusSchema.options) {
      const { service, subtasks, calls } = setUp(taskAfter(...RUNNING), subtask);
      const change = service.changeSubtask(subtask, toSubtask(to));
      if (nextSubtaskStatuses(subtask).includes(to)) {
        assert.equal((await change).status, to);
        const reads = to === "ready" ? [LIST] : to === "running" ? [FIND] : [];
        assert.deepEqual(calls, [...reads, SAVE_SUBTASK]);
      } else {
        await assert.rejects(change, InvalidTransitionError);
        assert.deepEqual(calls, []);
        assert.deepEqual([...subtasks.saved.values()], [subtask]);
      }
    }
  }
  assert.deepEqual(seen, new Set(SubtaskStatusSchema.options));
});

test("wrong details of a change are refused before anything is read", async () => {
  const task = taskAfter(...RUNNING);
  const subtask = subtaskAfter(newSubtask(), "ready", "running");
  const { service, calls } = setUp(task, subtask);
  for (const wrong of [
    { to: "failed", failure: { code: "Not a code", message: "2 tests failed" } },
    { to: "failed" },
    { to: "cancelled", cancellation: { requestedBy: "nobody" } },
  ]) {
    await assert.rejects(service.changeTask(task, wrong as TaskTransition), ZodError);
    await assert.rejects(service.changeSubtask(subtask, wrong as SubtaskTransition), ZodError);
  }
  // The reason of a failed attempt has no place in a subtask that is tried again.
  const again = { to: "ready", failure } as SubtaskTransition;
  await assert.rejects(service.changeSubtask(subtask, again), ZodError);
  assert.deepEqual(calls, []);
});

test("a task is queued only when its plan is saved", async () => {
  const foreign = { ...newSubtask(9), taskId: taskId(2) };
  for (const way of [PLANNING, [...QUEUED, "blocked"]] as TaskStatus[][]) {
    const task = taskAfter(...way);
    const without = setUp(task, foreign);
    await assert.rejects(without.service.changeTask(task, { to: "queued" }),
      rule(task.id, "no_plan", "cannot be queued now"));
    assert.deepEqual(without.calls, [LIST]);
    assert.deepEqual([...without.tasks.saved.values()], [task]);

    const { service } = setUp(task, foreign, newSubtask());
    assert.equal((await service.changeTask(task, { to: "queued" })).status, "queued");
  }
});

test("a task succeeds only when all its subtasks have succeeded", async () => {
  const task = taskAfter(...RUNNING);
  const [first, last] = [1, 3].map((n) =>
    subtaskAfter(newSubtask(n), "ready", "running", "succeeded"));
  for (const way of SUBTASK_WAYS) {
    // In the middle, because the order of the list means nothing.
    const other = subtaskAfter(newSubtask(2), ...way);
    const { service, tasks, calls } = setUp(task, first!, other, last!);
    const change = service.changeTask(task, { to: "succeeded" });
    if (other.status === "succeeded") {
      assert.equal((await change).status, "succeeded");
      continue;
    }
    await assert.rejects(change, rule(task.id, "subtasks_not_succeeded",
      `cannot be succeeded now: ${other.id} is ${other.status}.`));
    assert.deepEqual(calls, [LIST]);
    assert.deepEqual([...tasks.saved.values()], [task]);
  }
});

test("the error names every subtask that has not succeeded", async () => {
  const task = taskAfter(...RUNNING);
  const failed = subtaskAfter(newSubtask(2), "ready", "failed");
  const { service } = setUp(task, newSubtask(1), failed);
  await assert.rejects(service.changeTask(task, { to: "succeeded" }),
    rule(task.id, "subtasks_not_succeeded",
      `${subtaskId(1)} is pending`, `${subtaskId(2)} is failed`));
});

test("a task without subtasks cannot succeed", async () => {
  const task = taskAfter(...RUNNING);
  const { service, calls } = setUp(task);
  await assert.rejects(service.changeTask(task, { to: "succeeded" }), rule(task.id, "no_plan"));
  assert.deepEqual(calls, [LIST]);
});

test("a task can always fail or be cancelled, and its subtasks stay as they are", async () => {
  const subtasks = SUBTASK_WAYS.map((way, n) => subtaskAfter(newSubtask(n + 1), ...way));
  for (const way of TASK_WAYS) {
    const task = taskAfter(...way);
    if (isTerminalStatus(task.status)) continue;
    for (const to of ["failed", "cancelled"] as const) {
      if (!nextTaskStatuses(task).includes(to)) continue;
      const { service, subtasks: plan, calls } = setUp(task, ...subtasks);
      assert.equal((await service.changeTask(task, toTask(to))).status, to);
      assert.deepEqual(calls, [SAVE_TASK]);
      assert.deepEqual([...plan.saved.values()], subtasks);
    }
  }
});

test("a subtask is ready only when everything in dependsOn has succeeded", async () => {
  const task = taskAfter(...RUNNING);
  const waiting = newSubtask(1, [2, 3]);
  const done = subtaskAfter(newSubtask(2), "ready", "running", "succeeded");
  // Every way to `ready`: for the first time, to try again, and after a pause.
  for (const from of [
    [], ["ready", "running"], ["ready", "waiting_approval"], ["ready", "blocked"],
  ] as SubtaskStatus[][]) {
    const subtask = subtaskAfter(waiting, ...from);
    for (const way of SUBTASK_WAYS) {
      const other = subtaskAfter(newSubtask(3), ...way);
      // The last one is not in dependsOn, so its status does not matter.
      const { service, subtasks, calls } = setUp(task, subtask, done, other, newSubtask(4));
      const change = service.changeSubtask(subtask, { to: "ready" });
      if (other.status === "succeeded") {
        assert.equal((await change).status, "ready");
        continue;
      }
      await assert.rejects(change, (error: Error) => {
        assert.ok(!error.message.includes(done.id) && !error.message.includes(subtaskId(4)));
        return rule(subtask.id, "dependencies_not_succeeded",
          `cannot be ready now: ${other.id} is ${other.status}.`)(error);
      });
      assert.deepEqual(calls, [LIST]);
      assert.deepEqual(subtasks.saved.get(subtask.id), subtask);
    }
  }
});

test("a dependency that is not saved counts as not succeeded", async () => {
  const subtask = newSubtask(1, [2]);
  const { service, calls } = setUp(taskAfter(...RUNNING), subtask);
  await assert.rejects(service.changeSubtask(subtask, { to: "ready" }),
    rule(subtask.id, "dependencies_not_succeeded", `${subtaskId(2)} is not saved`));
  assert.deepEqual(calls, [LIST]);
});

test("the error names every dependency that has not succeeded", async () => {
  const subtask = newSubtask(1, [2, 3]);
  const failed = subtaskAfter(newSubtask(3), "ready", "failed");
  const { service } = setUp(taskAfter(...RUNNING), subtask, newSubtask(2), failed);
  await assert.rejects(service.changeSubtask(subtask, { to: "ready" }),
    rule(subtask.id, "dependencies_not_succeeded",
      `${subtaskId(2)} is pending`, `${subtaskId(3)} is failed`));
});

test("a subtask is running only while its task is running", async () => {
  // Every way to `running`: the start of an attempt, and after a pause.
  for (const from of [
    ["ready"], ["ready", "running", "waiting_approval"], ["ready", "running", "blocked"],
  ] as SubtaskStatus[][]) {
    const subtask = subtaskAfter(newSubtask(), ...from);
    for (const way of TASK_WAYS) {
      const task = taskAfter(...way);
      const { service, subtasks, calls } = setUp(task, subtask);
      const change = service.changeSubtask(subtask, { to: "running" });
      if (task.status === "running") {
        assert.equal((await change).status, "running");
        continue;
      }
      await assert.rejects(change, rule(subtask.id, "task_not_running",
        `cannot be running now: ${task.id} is ${task.status}.`));
      assert.deepEqual(calls, [FIND]);
      assert.deepEqual([...subtasks.saved.values()], [subtask]);
    }
  }
});

test("a subtask cannot start if its task does not exist", async () => {
  const subtask = { ...subtaskAfter(newSubtask(), "ready"), taskId: taskId(9) };
  const { service, calls } = setUp(taskAfter(...RUNNING), subtask);
  await assert.rejects(service.changeSubtask(subtask, { to: "running" }), (error) => {
    assert.ok(error instanceof TaskNotFoundError);
    assert.equal(error.taskId, taskId(9));
    return true;
  });
  assert.deepEqual(calls, [`find ${taskId(9)}`]);
});

test("a running subtask can still end after its task has ended", async () => {
  const task = taskAfter(...RUNNING, "cancelled");
  const subtask = subtaskAfter(newSubtask(), "ready", "running");
  for (const to of ["succeeded", "failed", "cancelled"] as const) {
    const { service, calls } = setUp(task, subtask);
    assert.equal((await service.changeSubtask(subtask, toSubtask(to))).status, to);
    assert.deepEqual(calls, [SAVE_SUBTASK]);
  }
});

test("a subtask that is tried again counts its attempts", async () => {
  const first = subtaskAfter(newSubtask(), "ready", "running");
  const { service } = setUp(taskAfter(...RUNNING), first);
  const ready = await service.changeSubtask(first, { to: "ready" });
  const second = await service.changeSubtask(ready, { to: "running" });
  assert.deepEqual([first.attempts, ready.attempts, second.attempts], [1, 1, 2]);
});

test("a late result of the first attempt does not end the second one", async () => {
  const first = subtaskAfter(newSubtask(), "ready", "running");
  const { service, subtasks } = setUp(taskAfter(...RUNNING), first);
  const second = await service.changeSubtask(
    await service.changeSubtask(first, { to: "ready" }), { to: "running" });
  for (const to of ["succeeded", "failed"] as const) {
    await assert.rejects(service.changeSubtask(first, toSubtask(to)), conflict(first.id));
  }
  assert.deepEqual([...subtasks.saved.values()], [second]);
});

test("an old start does not take a task past a question for the user", async () => {
  const queued = taskAfter(...QUEUED);
  const { service, tasks } = setUp(queued, newSubtask());
  const waiting = await service.changeTask(
    await service.changeTask(queued, { to: "running" }), { to: "waiting_approval" });
  await assert.rejects(service.changeTask(queued, { to: "running" }), conflict(queued.id));
  assert.deepEqual([...tasks.saved.values()], [waiting]);
});

test("only one of two callers starts a subtask", async () => {
  const subtask = subtaskAfter(newSubtask(), "ready");
  const { service, subtasks, calls } = setUp(taskAfter(...RUNNING), subtask);
  const start = () => service.changeSubtask(subtask, { to: "running" });
  const [first, second] = await Promise.allSettled([start(), start()]);
  assert.equal(first.status, "fulfilled");
  assert.ok(second.status === "rejected" && conflict(subtask.id)(second.reason));
  assert.equal(subtasks.saved.get(subtask.id)?.attempts, 1);
  assert.deepEqual(calls, [FIND, FIND, SAVE_SUBTASK, SAVE_SUBTASK]);
});

test("a task that the user cancels at the last moment stays cancelled", async () => {
  const task = taskAfter(...QUEUED);
  const cancelled = transitionTask(task, { to: "cancelled", cancellation }, at(2));
  const { service, tasks, calls } = setUp(task, newSubtask());
  tasks.interrupt = () => tasks.saved.set(task.id, cancelled);
  await assert.rejects(service.changeTask(task, { to: "running" }), conflict(task.id));
  assert.deepEqual(calls, [SAVE_TASK]);
  assert.deepEqual([...tasks.saved.values()], [cancelled]);
});

test("a subtask can start just as its task is cancelled, but the next one cannot", async () => {
  // Nothing can prevent this: tasks and subtasks are saved one by one.
  const task = taskAfter(...RUNNING);
  const cancelled = transitionTask(task, { to: "cancelled", cancellation }, at(2));
  const [first, second] = [1, 2].map((n) => subtaskAfter(newSubtask(n), "ready"));
  const { service, tasks, subtasks } = setUp(task, first!, second!);
  subtasks.interrupt = () => tasks.saved.set(task.id, cancelled);
  const started = await service.changeSubtask(first!, { to: "running" });
  await assert.rejects(service.changeSubtask(second!, { to: "running" }),
    rule(second!.id, "task_not_running", "cancelled"));
  assert.deepEqual([...tasks.saved.values()], [cancelled]);
  assert.deepEqual([...subtasks.saved.values()], [started, second]);
});

test("an error of a repository reaches the caller unchanged, without a second try", async () => {
  const error = new Error("The disk is gone");
  const task = taskAfter(...PLANNING);
  const subtask = subtaskAfter(newSubtask(), "ready");
  for (const [method, change] of [
    ["listByTask", ({ service }) => service.changeTask(task, { to: "queued" })],
    ["listByTask", ({ service }) => service.changeSubtask(newSubtask(), { to: "ready" })],
    ["saveTask", ({ service }) => service.changeTask(task, { to: "queued" })],
    ["find", ({ service }) => service.changeSubtask(subtask, { to: "running" })],
    ["saveSubtask", ({ service }) => service.changeSubtask(subtask, { to: "blocked" })],
  ] as [string, (all: ReturnType<typeof setUp>) => Promise<unknown>][]) {
    const all = setUp(task, subtask);
    let failures = 0;
    const fail = () => {
      failures++;
      return Promise.reject(error);
    };
    if (method === "listByTask") all.subtasks.listByTask = fail;
    if (method === "saveTask") all.tasks.replace = fail;
    if (method === "find") all.tasks.find = fail;
    if (method === "saveSubtask") all.subtasks.replace = fail;
    await assert.rejects(change(all), (e) => e === error);
    assert.equal(failures, 1, method);
    assert.deepEqual([...all.tasks.saved.values(), ...all.subtasks.saved.values()],
      [task, subtask]);
  }
});
