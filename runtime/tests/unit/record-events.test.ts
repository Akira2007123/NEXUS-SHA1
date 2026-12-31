import assert from "node:assert/strict";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { ZodError } from "zod";
import {
  ConflictError, EventAppendError, EventIdSchema, recordEvents, SubtaskPlanSchema, TaskEventSchema,
  transitionSubtask, transitionTask, type EventId, type EventLogDependencies, type EventRepository,
  type Subtask, type SubtaskId, type SubtaskPlan, type SubtaskRepository, type Task,
  type TaskEvent, type TaskId, type TaskRepository, type Timestamp,
} from "../../src/index.ts";
import { at, newSubtask, newTask, requestId, subtaskId, taskId } from "./support.ts";

const eventId = (n = 1) =>
  EventIdSchema.parse(`event_00000000-0000-4000-8000-${String(n).padStart(12, "0")}`);

/** One storage in memory for tasks, subtasks and events. It writes down every write. */
class Storage {
  readonly tasks = new Map<string, Task>();
  readonly subtasks = new Map<string, Subtask>();
  readonly events: TaskEvent[] = [];
  readonly calls: string[] = [];
  /** Run before and after a write. One that throws is a storage that fails there. */
  beforeSave = () => {};
  afterSave = () => {};
  beforeAppend = () => {};
  afterAppend = () => {};

  save(call: string, write: () => void): void {
    this.calls.push(call);
    this.beforeSave();
    write();
    this.afterSave();
  }
}

/** Saves `next` if the stored value still equals `current`, like every repository must. */
function replaceIn<T extends Task | Subtask>(saved: Map<string, T>, current: T, next: T): void {
  if (!isDeepStrictEqual(saved.get(current.id), current)) throw new ConflictError(current.id);
  saved.set(next.id, next);
}

class FakeTasks implements TaskRepository {
  readonly #storage: Storage;

  constructor(storage: Storage) {
    this.#storage = storage;
  }

  async add(task: Task): Promise<void> {
    this.#storage.save("add", () => this.#storage.tasks.set(task.id, task));
  }

  async find(id: TaskId): Promise<Task | undefined> {
    return this.#storage.tasks.get(id);
  }

  async replace(current: Task, next: Task): Promise<void> {
    this.#storage.save("replace task", () => replaceIn(this.#storage.tasks, current, next));
  }
}

class FakeSubtasks implements SubtaskRepository {
  readonly #storage: Storage;

  constructor(storage: Storage) {
    this.#storage = storage;
  }

  async addPlan(plan: SubtaskPlan): Promise<void> {
    this.#storage.save("addPlan", () => {
      for (const subtask of plan) this.#storage.subtasks.set(subtask.id, subtask);
    });
  }

  async find(id: SubtaskId): Promise<Subtask | undefined> {
    return this.#storage.subtasks.get(id);
  }

  async listByTask(id: TaskId): Promise<readonly Subtask[]> {
    return [...this.#storage.subtasks.values()].filter((subtask) => subtask.taskId === id);
  }

  async replace(current: Subtask, next: Subtask): Promise<void> {
    this.#storage.save("replace subtask", () => replaceIn(this.#storage.subtasks, current, next));
  }
}

class FakeEvents implements EventRepository {
  readonly #storage: Storage;

  constructor(storage: Storage) {
    this.#storage = storage;
  }

  async append(event: TaskEvent): Promise<void> {
    const { events, calls } = this.#storage;
    calls.push("append");
    this.#storage.beforeAppend();
    if (events.some(({ id }) => id === event.id)) throw new Error(`${event.id} is already used`);
    events.push(event);
    this.#storage.afterAppend();
  }

  async listByTask(id: TaskId): Promise<readonly TaskEvent[]> {
    return this.#storage.events.filter((event) => event.taskId === id);
  }
}

/**
 * The repositories that write events, on a new storage. The events get the IDs 1, 2, 3, … and
 * the clock gives the times 100, 200, 300, …
 */
function setUp(changes: Partial<EventLogDependencies> = {}) {
  const storage = new Storage();
  let ids = 0;
  let times = 0;
  const events = new FakeEvents(storage);
  const recorded = recordEvents({
    tasks: new FakeTasks(storage),
    subtasks: new FakeSubtasks(storage),
    events,
    newEventId: () => {
      storage.calls.push("newEventId");
      return eventId(++ids);
    },
    now: () => at(++times * 100),
    ...changes,
  });
  return { storage, recorded, events, times: () => times };
}

type Recorded = ReturnType<typeof recordEvents>;

const task = newTask();
const validating = transitionTask(task, { to: "validating" }, at(3));
const plan = SubtaskPlanSchema.parse([newSubtask(1), newSubtask(2, [1])]);
const pending = newSubtask(1);
const ready = transitionSubtask(pending, { to: "ready" }, at(4));
const running = transitionSubtask(ready, { to: "running" }, at(5));

/** The four ways to write, what each needs in the storage, and the event that it must give. */
const WRITES: readonly {
  readonly call: string;
  readonly before: readonly (Task | Subtask)[];
  readonly after: readonly (Task | Subtask)[];
  readonly write: (recorded: Recorded) => Promise<void>;
  readonly event: object;
}[] = [{
  call: "add",
  before: [],
  after: [task],
  write: ({ tasks }) => tasks.add(task),
  event: { type: "task.created", occurredAt: at(0), payload: { requestId: requestId() } },
}, {
  call: "replace task",
  before: [task],
  after: [validating],
  write: ({ tasks }) => tasks.replace(task, validating),
  event: {
    type: "task.status_changed",
    occurredAt: at(3),
    payload: { from: "created", to: "validating" },
  },
}, {
  call: "addPlan",
  before: [],
  after: plan,
  write: ({ subtasks }) => subtasks.addPlan(plan),
  event: {
    type: "subtask.plan_saved",
    occurredAt: at(100),
    payload: { subtaskIds: [subtaskId(1), subtaskId(2)] },
  },
}, {
  call: "replace subtask",
  before: [ready],
  after: [running],
  write: ({ subtasks }) => subtasks.replace(ready, running),
  event: {
    type: "subtask.status_changed",
    subtaskId: subtaskId(1),
    occurredAt: at(5),
    payload: { from: "ready", to: "running", attempts: 1 },
  },
}];

/** Runs `check` once for each way to write, with a new storage that is ready for it. */
async function forEachWrite(
  check: (write: typeof WRITES[number], context: ReturnType<typeof setUp> & {
    /** Everything in the storage except the events. */
    readonly saved: () => readonly (Task | Subtask)[];
  }) => Promise<void>,
  changes: Partial<EventLogDependencies> = {},
): Promise<void> {
  for (const write of WRITES) {
    const context = setUp(changes);
    const { tasks, subtasks } = context.storage;
    for (const value of write.before) {
      if ("request" in value) tasks.set(value.id, value);
      else subtasks.set(value.id, value);
    }
    await check(write, { ...context, saved: () => [...tasks.values(), ...subtasks.values()] });
  }
}

const fails = (error: Error) => (): never => {
  throw error;
};

/** Gives the EventAppendError that `write` must fail with. */
async function appendError(write: Promise<void>): Promise<EventAppendError> {
  const error: unknown = await write.then(() => undefined, (reason: unknown) => reason);
  assert.ok(error instanceof EventAppendError, `got ${error}`);
  return error;
}

test("each write saves the change and then one event about it", async () => {
  await forEachWrite(async ({ call, after, write, event }, { storage, recorded, saved }) => {
    await write(recorded);
    assert.deepEqual(saved(), after);
    assert.deepEqual(storage.events, [{ id: eventId(1), version: 1, taskId: taskId(), ...event }]);
    assert.deepEqual(storage.calls, ["newEventId", call, "append"]);
  });
});

test("an event is complete, checked and cannot be changed when it is saved", async () => {
  await forEachWrite(async ({ write }, { storage, recorded }) => {
    await write(recorded);
    assert.deepEqual(TaskEventSchema.parse(storage.events[0]), storage.events[0]);
    assert.ok(Object.isFrozen(storage.events[0]));
  });
});

test("the clock is asked only for a plan, which has no time of its own", async () => {
  await forEachWrite(async ({ call, write }, { recorded, times }) => {
    await write(recorded);
    assert.equal(times(), call === "addPlan" ? 1 : 0);
  });
});

test("a second attempt shows in the number of attempts", async () => {
  const { storage, recorded } = setUp();
  storage.subtasks.set(pending.id, pending);
  let current = pending;
  for (const [index, to] of (["ready", "running", "ready", "running"] as const).entries()) {
    const next = transitionSubtask(current, { to }, at(index + 1));
    await recorded.subtasks.replace(current, next);
    current = next;
  }
  assert.deepEqual(storage.events.map(({ payload }) => payload), [
    { from: "pending", to: "ready", attempts: 0 },
    { from: "ready", to: "running", attempts: 1 },
    { from: "running", to: "ready", attempts: 1 },
    { from: "ready", to: "running", attempts: 2 },
  ]);
});

test("reading gives what is saved and writes no event", async () => {
  const { storage, recorded: { tasks, subtasks } } = setUp();
  storage.tasks.set(task.id, task);
  storage.subtasks.set(pending.id, pending);
  assert.equal(await tasks.find(task.id), task);
  assert.equal(await tasks.find(taskId(9)), undefined);
  assert.equal(await subtasks.find(pending.id), pending);
  assert.equal(await subtasks.find(subtaskId(9)), undefined);
  assert.deepEqual(await subtasks.listByTask(task.id), [pending]);
  assert.deepEqual(await subtasks.listByTask(taskId(9)), []);
  assert.deepEqual([storage.events, storage.calls], [[], []]);
});

test("an error while reading reaches the caller unchanged", async () => {
  const broken = new Error("cannot read");
  const find = async () => fails(broken)();
  const { recorded: { tasks, subtasks } } = setUp({
    tasks: Object.assign(new FakeTasks(new Storage()), { find }),
    subtasks: Object.assign(new FakeSubtasks(new Storage()), { find, listByTask: find }),
  });
  const same = (error: unknown) => error === broken;
  await assert.rejects(tasks.find(task.id), same);
  await assert.rejects(subtasks.find(pending.id), same);
  await assert.rejects(subtasks.listByTask(task.id), same);
});

test("a change that the storage refuses gives its own error and no event", async () => {
  await forEachWrite(async ({ before, write }, { storage, recorded, saved }) => {
    const refused = new ConflictError(taskId());
    storage.beforeSave = fails(refused);
    await assert.rejects(write(recorded), (error) => error === refused);
    assert.deepEqual([saved(), storage.events], [before, []]);
    assert.ok(!storage.calls.includes("append"));
  });
});

test("if only the answer of a saved change is lost, no event is written", async () => {
  await forEachWrite(async ({ after, write }, { storage, recorded, saved }) => {
    const lost = new Error("connection lost");
    storage.afterSave = fails(lost);
    await assert.rejects(write(recorded), (error) => error === lost);
    assert.deepEqual([saved(), storage.events], [after, []]);
  });
});

test("if the event is not saved, the error has it and says that the change is saved", async () => {
  await forEachWrite(async ({ call, after, write, event }, { storage, recorded, saved }) => {
    const cause = new Error("cannot reach postgres://nexus:hunter2@db");
    storage.beforeAppend = fails(cause);
    const error = await appendError(write(recorded));
    assert.equal(error.name, "EventAppendError");
    assert.equal(error.cause, cause);
    assert.deepEqual(error.event, { id: eventId(1), version: 1, taskId: taskId(), ...event });
    assert.equal(error.message,
      `A change of ${taskId()} is saved, but its event ${eventId(1)} may be missing.`);
    assert.deepEqual([saved(), storage.events], [after, []]);
    // Nothing tries again by itself.
    assert.deepEqual(storage.calls, ["newEventId", call, "append"]);
  });
});

test("if only the answer of a saved event is lost, the event is already in the log", async () => {
  await forEachWrite(async ({ after, write }, { storage, recorded, events, saved }) => {
    storage.afterAppend = fails(new Error("connection lost"));
    const { event } = await appendError(write(recorded));
    assert.deepEqual(await events.listByTask(taskId()), [event]);
    assert.deepEqual(saved(), after);
  });
});

test("a ConflictError of the event storage does not look like a refused change", async () => {
  await forEachWrite(async ({ write }, { storage, recorded }) => {
    const conflict = new ConflictError(taskId());
    storage.beforeAppend = fails(conflict);
    const error = await appendError(write(recorded));
    assert.ok(!((error as Error) instanceof ConflictError));
    assert.equal(error.cause, conflict);
  });
});

test("an append that fails at once, or without an Error object, is not lost", async () => {
  for (const cause of [new Error("closed"), "closed", undefined]) {
    const append = (): never => {
      throw cause;
    };
    const { recorded } = setUp({ events: { append, listByTask: async () => [] } });
    assert.equal((await appendError(recorded.tasks.add(task))).cause, cause);
  }
});

test("if the ID of the event is already used, the change is saved without an event", async () => {
  await forEachWrite(async ({ after, write }, { storage, recorded, saved }) => {
    const other = TaskEventSchema.parse({
      id: eventId(1),
      version: 1,
      type: "task.created",
      taskId: taskId(9),
      occurredAt: at(0),
      payload: { requestId: requestId() },
    });
    storage.events.push(other);
    await appendError(write(recorded));
    assert.deepEqual([saved(), storage.events], [after, [other]]);
  });
});

test("if the ID of the event has a wrong form, nothing is saved", async () => {
  await forEachWrite(async ({ before, write }, { storage, recorded, saved }) => {
    await assert.rejects(write(recorded), ZodError);
    assert.deepEqual([saved(), storage.events, storage.calls], [before, [], []]);
  }, { newEventId: () => "event_1" as EventId });
});

test("if the time of the event has a wrong form, nothing is saved", async () => {
  const today = "today" as Timestamp;
  const { storage, recorded: { tasks, subtasks } } = setUp({ now: () => today });
  storage.tasks.set(task.id, task);
  storage.subtasks.set(ready.id, ready);
  await assert.rejects(tasks.add({ ...task, id: taskId(2), createdAt: today }), ZodError);
  await assert.rejects(tasks.replace(task, { ...validating, updatedAt: today }), ZodError);
  await assert.rejects(subtasks.addPlan(plan), ZodError);
  await assert.rejects(subtasks.replace(ready, { ...running, updatedAt: today }), ZodError);
  assert.deepEqual([...storage.tasks.values(), ...storage.subtasks.values()], [task, ready]);
  assert.deepEqual([storage.events, new Set(storage.calls)], [[], new Set(["newEventId"])]);
});

test("if the ID or the time cannot be made, nothing is saved", async () => {
  const broken = new Error("no more random numbers");
  await forEachWrite(async ({ before, write }, { storage, recorded, saved }) => {
    await assert.rejects(write(recorded), (error) => error === broken);
    assert.deepEqual([saved(), storage.events, storage.calls], [before, [], []]);
  }, { newEventId: fails(broken) });

  const { storage, recorded } = setUp({ now: fails(broken) });
  await assert.rejects(recorded.subtasks.addPlan(plan), (error) => error === broken);
  assert.deepEqual([storage.subtasks.size, storage.events], [0, []]);
});

test("a replacement with the same status and an empty plan are refused before saving", async () => {
  const { storage, recorded: { tasks, subtasks } } = setUp();
  storage.tasks.set(task.id, task);
  storage.subtasks.set(ready.id, ready);
  await assert.rejects(tasks.replace(task, { ...task, updatedAt: at(9) }), ZodError);
  await assert.rejects(subtasks.replace(ready, { ...ready, updatedAt: at(9) }), ZodError);
  await assert.rejects(subtasks.addPlan([]), ZodError);
  assert.deepEqual([...storage.tasks.values(), ...storage.subtasks.values()], [task, ready]);
  assert.deepEqual([storage.events, new Set(storage.calls)], [[], new Set(["newEventId"])]);
});

test("the dependencies may be methods that use their own object", async () => {
  const storage = new Storage();
  class Dependencies implements EventLogDependencies {
    readonly tasks = new FakeTasks(storage);
    readonly subtasks = new FakeSubtasks(storage);
    readonly events = new FakeEvents(storage);
    count = 0;
    newEventId() {
      return eventId(++this.count);
    }
    now() {
      return at(this.count);
    }
  }
  const { tasks, subtasks } = recordEvents(new Dependencies());
  await tasks.add(task);
  await subtasks.addPlan(plan);
  assert.deepEqual(storage.events.map(({ id }) => id), [eventId(1), eventId(2)]);
});
