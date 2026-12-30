// The way of a task from its request to its end, with the three services and the real files in
// global/agents/. The repositories are only in memory, so this does not show that a real storage
// is right.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import {
  ConflictError, createSubtask, LifecycleRuleError, loadAgentRegistry, SubtaskPlanService,
  TaskLifecycleService, TaskService, type Subtask, type SubtaskId, type SubtaskPlan,
  type SubtaskRepository, type Task, type TaskId, type TaskRepository,
} from "../../src/index.ts";
import { at, cancellation, failure, request, subtaskId, taskId } from "../unit/support.ts";

/** Saves `next` if the stored value still equals `current`, like every repository must. */
function replaceIn<T extends Task | Subtask>(saved: Map<string, T>, current: T, next: T): void {
  if (!isDeepStrictEqual(saved.get(current.id), current)) throw new ConflictError(current.id);
  saved.set(next.id, next);
}

class MemoryTasks implements TaskRepository {
  readonly #tasks = new Map<string, Task>();

  async add(task: Task): Promise<void> {
    assert.ok(!this.#tasks.has(task.id));
    this.#tasks.set(task.id, task);
  }

  async find(id: TaskId): Promise<Task | undefined> {
    return this.#tasks.get(id);
  }

  async replace(current: Task, next: Task): Promise<void> {
    replaceIn(this.#tasks, current, next);
  }
}

class MemorySubtasks implements SubtaskRepository {
  readonly #subtasks = new Map<string, Subtask>();

  async addPlan(plan: SubtaskPlan): Promise<void> {
    const id = plan[0]!.taskId;
    const saved = [...this.#subtasks.values()];
    if (saved.some((subtask) => subtask.taskId === id)) throw new ConflictError(id);
    for (const subtask of plan) this.#subtasks.set(subtask.id, subtask);
  }

  async find(id: SubtaskId): Promise<Subtask | undefined> {
    return this.#subtasks.get(id);
  }

  async listByTask(id: TaskId): Promise<readonly Subtask[]> {
    return [...this.#subtasks.values()].filter((subtask) => subtask.taskId === id);
  }

  async replace(current: Subtask, next: Subtask): Promise<void> {
    replaceIn(this.#subtasks, current, next);
  }
}

/**
 * A running task with one subtask for each agent, each waiting for the one before it. Everything
 * was done through the services.
 */
async function setUp() {
  const tasks = new MemoryTasks();
  const subtasks = new MemorySubtasks();
  const agents = await loadAgentRegistry();
  let times = 0;
  const now = () => at(++times);
  const taskService = new TaskService({ repository: tasks, newTaskId: () => taskId(), now });
  const planService = new SubtaskPlanService({ tasks, subtasks, agents });
  const lifecycle = new TaskLifecycleService({ tasks, subtasks, now });

  const created = await taskService.create(request());
  const validating = await lifecycle.changeTask(created, { to: "validating" });
  const planning = await lifecycle.changeTask(validating, { to: "planning" });
  await planService.save(created.id, agents.list().map(({ id }, index) => createSubtask({
    id: subtaskId(index + 1),
    taskId: created.id,
    agentId: id,
    instructions: `Do the work of ${id}`,
    dependsOn: index === 0 ? [] : [subtaskId(index)],
    at: now(),
  })));
  const queued = await lifecycle.changeTask(planning, { to: "queued" });
  await lifecycle.changeTask(queued, { to: "running" });

  const task = () => taskService.get(created.id);
  const subtask = async (n: number) => (await subtasks.find(subtaskId(n)))!;
  const statuses = async () => (await subtasks.listByTask(created.id)).map(({ status }) => status);
  const start = async (n: number) => {
    const ready = await lifecycle.changeSubtask(await subtask(n), { to: "ready" });
    return lifecycle.changeSubtask(ready, { to: "running" });
  };
  return { lifecycle, task, subtask, statuses, start };
}

const refusedFor = (reason: LifecycleRuleError["reason"]) => (error: unknown) =>
  error instanceof LifecycleRuleError && error.reason === reason;

test("a task succeeds after its six subtasks succeeded one after another", async () => {
  const { lifecycle, task, subtask, statuses, start } = await setUp();
  assert.equal((await statuses()).length, 6);
  for (let n = 1; n <= 6; n++) {
    if (n < 6) {
      await assert.rejects(lifecycle.changeSubtask(await subtask(n + 1), { to: "ready" }),
        refusedFor("dependencies_not_succeeded"));
    }
    await assert.rejects(lifecycle.changeTask(await task(), { to: "succeeded" }),
      refusedFor("subtasks_not_succeeded"));
    await lifecycle.changeSubtask(await start(n), { to: "succeeded" });
  }
  assert.deepEqual(await statuses(), Array(6).fill("succeeded"));
  await lifecycle.changeTask(await task(), { to: "succeeded" });
  assert.equal((await task()).status, "succeeded");
});

test("after a cancellation, running work can end but nothing else can start", async () => {
  const { lifecycle, task, subtask, statuses, start } = await setUp();
  await lifecycle.changeSubtask(await start(1), { to: "succeeded" });
  const running = await start(2);
  await lifecycle.changeTask(await task(), { to: "cancelled", cancellation });
  await lifecycle.changeSubtask(running, { to: "succeeded" });

  const next = await lifecycle.changeSubtask(await subtask(3), { to: "ready" });
  await assert.rejects(lifecycle.changeSubtask(next, { to: "running" }),
    refusedFor("task_not_running"));
  assert.deepEqual(await statuses(),
    ["succeeded", "succeeded", "ready", "pending", "pending", "pending"]);
  assert.equal((await task()).status, "cancelled");
});

test("a failed subtask stops what waits for it, and the caller can end the task", async () => {
  const { lifecycle, task, subtask, statuses, start } = await setUp();
  await lifecycle.changeSubtask(await start(1), { to: "failed", failure });
  await assert.rejects(lifecycle.changeSubtask(await subtask(2), { to: "ready" }),
    refusedFor("dependencies_not_succeeded"));
  await assert.rejects(lifecycle.changeTask(await task(), { to: "succeeded" }),
    refusedFor("subtasks_not_succeeded"));
  assert.equal((await task()).status, "running");

  await lifecycle.changeTask(await task(), { to: "failed", failure });
  assert.equal((await task()).status, "failed");
  assert.deepEqual(await statuses(), ["failed", ...Array(5).fill("pending")]);
});
