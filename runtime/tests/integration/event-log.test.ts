// The event log of a task from its request to its end, with the three services and the real files
// in global/agents/. The repositories are only in memory, so this does not show that a real
// storage is right.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import {
  ConflictError, createSubtask, EventAppendError, EventIdSchema, loadAgentRegistry, recordEvents,
  SubtaskPlanService, TaskEventSchema, TaskLifecycleService, TaskService, type EventRepository,
  type Subtask, type SubtaskId, type SubtaskPlan, type SubtaskRepository, type Task,
  type TaskEvent, type TaskId, type TaskRepository, type TaskStatus,
} from "../../src/index.ts";
import { at, request, subtaskId, taskId } from "../unit/support.ts";

/** Saves `next` if the stored value still equals `current`, like every repository must. */
function replaceIn<T extends Task | Subtask>(saved: Map<string, T>, current: T, next: T): void {
  if (!isDeepStrictEqual(saved.get(current.id), current)) throw new ConflictError(current.id);
  saved.set(next.id, next);
}

/** Both write down in `saves` what they saved, in the words of `describe`. */
class MemoryTasks implements TaskRepository {
  readonly saved = new Map<string, Task>();
  readonly #saves: string[];

  constructor(saves: string[]) {
    this.#saves = saves;
  }

  async add(task: Task): Promise<void> {
    assert.ok(!this.saved.has(task.id));
    this.saved.set(task.id, task);
    this.#saves.push(`${task.id} for ${task.request.id}`);
  }

  async find(id: TaskId): Promise<Task | undefined> {
    return this.saved.get(id);
  }

  async replace(current: Task, next: Task): Promise<void> {
    replaceIn(this.saved, current, next);
    this.#saves.push(`${next.id} from ${current.status} to ${next.status}`);
  }
}

class MemorySubtasks implements SubtaskRepository {
  readonly saved = new Map<string, Subtask>();
  readonly #saves: string[];

  constructor(saves: string[]) {
    this.#saves = saves;
  }

  async addPlan(plan: SubtaskPlan): Promise<void> {
    const id = plan[0]!.taskId;
    if ((await this.listByTask(id)).length > 0) throw new ConflictError(id);
    for (const subtask of plan) this.saved.set(subtask.id, subtask);
    this.#saves.push(`${id} with ${plan.map((subtask) => subtask.id).join()}`);
  }

  async find(id: SubtaskId): Promise<Subtask | undefined> {
    return this.saved.get(id);
  }

  async listByTask(id: TaskId): Promise<readonly Subtask[]> {
    return [...this.saved.values()].filter((subtask) => subtask.taskId === id);
  }

  async replace(current: Subtask, next: Subtask): Promise<void> {
    replaceIn(this.saved, current, next);
    this.#saves.push(`${next.id} from ${current.status} to ${next.status}, try ${next.attempts}`);
  }
}

function describe(event: TaskEvent): string {
  switch (event.type) {
    case "task.created":
      return `${event.taskId} for ${event.payload.requestId}`;
    case "task.status_changed":
      return `${event.taskId} from ${event.payload.from} to ${event.payload.to}`;
    case "subtask.plan_saved":
      return `${event.taskId} with ${event.payload.subtaskIds.join()}`;
    case "subtask.status_changed": {
      const { from, to, attempts } = event.payload;
      return `${event.subtaskId} from ${from} to ${to}, try ${attempts}`;
    }
  }
}

class MemoryEvents implements EventRepository {
  readonly #events: TaskEvent[] = [];
  /** Runs before an event is saved. If it throws, the event is not saved. */
  before = async () => {};

  async append(event: TaskEvent): Promise<void> {
    await this.before();
    if (this.#events.some(({ id }) => id === event.id)) throw new Error("This ID is already used");
    this.#events.push(TaskEventSchema.parse(JSON.parse(JSON.stringify(event))));
  }

  async listByTask(id: TaskId): Promise<readonly TaskEvent[]> {
    return this.#events.filter((event) => event.taskId === id);
  }
}

/** The three services with an event log. The clock gives a new second for each call. */
async function setUp() {
  const saves: string[] = [];
  const tasks = new MemoryTasks(saves);
  const subtasks = new MemorySubtasks(saves);
  const events = new MemoryEvents();
  let ids = 0;
  let taskIds = 0;
  let times = 0;
  const now = () => at(++times);
  const newEventId = () =>
    EventIdSchema.parse(`event_00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`);
  const recorded = recordEvents({ tasks, subtasks, events, newEventId, now });
  const agents = await loadAgentRegistry();
  const taskService =
    new TaskService({ repository: recorded.tasks, newTaskId: () => taskId(++taskIds), now });
  const planService = new SubtaskPlanService({ ...recorded, agents });
  const lifecycle = new TaskLifecycleService({ ...recorded, now });

  const log = () => events.listByTask(taskId());
  const last = async () => (await log()).at(-1)!;
  const task = () => taskService.get(taskId());
  const subtask = async (n: number) => (await subtasks.find(subtaskId(n)))!;
  const change = async (...way: readonly Exclude<TaskStatus, "failed" | "cancelled">[]) => {
    for (const to of way) await lifecycle.changeTask(await task(), { to });
  };
  /** A running task with one subtask for each agent, each waiting for the one before it. */
  const start = async (fields: object = {}, instructions = "Do your work") => {
    await taskService.create(request(fields));
    await change("validating", "planning");
    await planService.save(taskId(), agents.list().map(({ id }, index) => createSubtask({
      id: subtaskId(index + 1),
      taskId: taskId(),
      agentId: id,
      instructions,
      dependsOn: index === 0 ? [] : [subtaskId(index)],
      at: now(),
    })));
    await change("queued", "running");
  };
  return {
    saves, tasks, subtasks, events, taskService, lifecycle, log, last, task, subtask, change, start,
  };
}

test("the log of a task that succeeds has each saved change once and in order", async () => {
  const { saves, lifecycle, log, task, subtask, change, start } = await setUp();
  await start();
  for (let n = 1; n <= 6; n++) {
    for (const to of ["ready", "running", "succeeded"] as const) {
      await lifecycle.changeSubtask(await subtask(n), { to });
    }
  }
  await change("succeeded");

  const events = await log();
  assert.deepEqual(events.map(describe), saves);
  assert.equal(events.length, 1 + 1 + 5 + 6 * 3);
  assert.equal(new Set(events.map(({ id }) => id)).size, events.length);

  const { status, updatedAt } = await task();
  const last = events.at(-1)!;
  assert.ok(last.type === "task.status_changed");
  assert.deepEqual([last.payload.to, last.occurredAt], [status, updatedAt]);
  for (let n = 1; n <= 6; n++) {
    const saved = await subtask(n);
    const end = events.findLast((event) => "subtaskId" in event && event.subtaskId === saved.id)!;
    assert.ok(end.type === "subtask.status_changed");
    assert.deepEqual([end.payload.to, end.payload.attempts, end.occurredAt],
      [saved.status, saved.attempts, saved.updatedAt]);
  }
});

test("a second attempt is seen in the log", async () => {
  const { lifecycle, log, subtask, start } = await setUp();
  await start();
  for (const to of ["ready", "running", "ready", "running", "succeeded"] as const) {
    await lifecycle.changeSubtask(await subtask(1), { to });
  }
  const started = (await log()).flatMap((event) =>
    event.type === "subtask.status_changed" && event.payload.to === "running"
      ? [event.payload.attempts] : []);
  assert.deepEqual(started, [1, 2]);
});

test("each pause and each end of it is in the log, and so is a cancelled task", async () => {
  const { saves, lifecycle, log, task, subtask, change, start } = await setUp();
  await start();
  const before = saves.length;
  const way = ["blocked", "pending", "ready", "waiting_approval", "ready", "running",
    "waiting_approval", "running", "blocked"] as const;
  for (const to of way) await lifecycle.changeSubtask(await subtask(1), { to });
  await change("waiting_approval", "running", "blocked");
  await lifecycle.changeTask(await task(),
    { to: "cancelled", cancellation: { requestedBy: "user" } });
  assert.equal(saves.length, before + way.length + 4);
  assert.deepEqual((await log()).map(describe), saves);
});

test("text of the user, the planner or an agent does not get into the log", async () => {
  const secret = "hunter2 is my password";
  // A code has only small letters, numbers and _, and a token can look like that too.
  const token = "ghp_16c7e42f292c6912e7710c838347ae17";
  const { tasks, subtasks, saves, lifecycle, log, task, subtask, start } = await setUp();
  await start({ objective: secret, acceptanceCriteria: [secret], constraints: [secret] }, secret);
  const failed = { to: "failed", failure: { code: token, message: secret } } as const;
  const cancelled =
    { to: "cancelled", cancellation: { requestedBy: "user", reason: secret } } as const;
  await lifecycle.changeSubtask(await subtask(1), { to: "ready" });
  await lifecycle.changeSubtask(await subtask(1), failed);
  await lifecycle.changeSubtask(await subtask(2), cancelled);
  await lifecycle.changeTask(await task(), failed);

  const state = JSON.stringify([...tasks.saved.values(), ...subtasks.saved.values()]);
  assert.ok(state.includes(secret) && state.includes(token));
  const text = JSON.stringify(await log());
  assert.equal((await log()).length, saves.length);
  for (const hidden of [secret, "hunter2", token, "ghp_"]) assert.ok(!text.includes(hidden));
});

test("if the event of a new task is not saved, the error leads to the task", async () => {
  const { saves, events, taskService, log, change } = await setUp();
  events.before = async () => {
    throw new Error("storage is full");
  };
  const error: unknown = await taskService.create(request()).catch((reason: unknown) => reason);
  assert.ok(error instanceof EventAppendError);
  assert.equal((await taskService.get(error.event.taskId)).status, "created");
  assert.deepEqual(await log(), []);

  // The repair that the README describes. Doing it twice adds nothing.
  events.before = async () => {};
  for (let times = 1; times <= 2; times++) {
    const saved = await events.listByTask(error.event.taskId);
    if (!saved.some((event) => isDeepStrictEqual(event, error.event))) {
      await events.append(error.event);
    }
  }
  await change("validating");
  assert.deepEqual((await log()).map(describe), saves);
  assert.equal(saves.length, 2);
});

test("if two callers change the same task, there is one change and one event", async () => {
  const { saves, lifecycle, log, task, start } = await setUp();
  await start();
  const before = (await log()).length;
  const running = await task();
  const results = await Promise.allSettled([
    lifecycle.changeTask(running, { to: "blocked" }),
    lifecycle.changeTask(running, { to: "cancelled", cancellation: { requestedBy: "user" } }),
  ]);
  assert.deepEqual(results.map(({ status }) => status), ["fulfilled", "rejected"]);
  assert.ok(results[1]!.status === "rejected" && results[1]!.reason instanceof ConflictError);
  assert.equal((await log()).length, before + 1);
  assert.deepEqual((await log()).map(describe), saves);
});

test("events of changes that overlap can be in another order than the changes", async () => {
  // Nothing can prevent this: a change and its event are saved one after the other.
  const { saves, events, lifecycle, log, subtask, start } = await setUp();
  await start();
  const ready = await lifecycle.changeSubtask(await subtask(1), { to: "ready" });
  let arrived = () => {};
  let go = () => {};
  const waiting = new Promise<void>((resolve) => arrived = resolve);
  const gate = new Promise<void>((resolve) => go = resolve);
  events.before = async () => {
    events.before = async () => {};
    arrived();
    await gate;
  };
  const slow = lifecycle.changeSubtask(ready, { to: "running" });
  await waiting;
  await lifecycle.changeSubtask(await subtask(1), { to: "succeeded" });
  go();
  await slow;
  assert.deepEqual((await log()).slice(-2).map(describe), saves.slice(-2).reverse());
});

test("leaving waiting_approval is only a change of status, and shows no approval", async () => {
  const { last, change, task, start } = await setUp();
  await start();
  // Nobody approves anything here, and the work goes on all the same.
  await change("waiting_approval", "running");
  const { id, ...event } = await last();
  assert.deepEqual(event, {
    version: 1,
    type: "task.status_changed",
    taskId: taskId(),
    occurredAt: (await task()).updatedAt,
    payload: { from: "waiting_approval", to: "running" },
  });
});
