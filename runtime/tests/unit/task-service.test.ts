import assert from "node:assert/strict";
import { test } from "node:test";
import { ZodError } from "zod";
import {
  TaskNotFoundError, TaskService, transitionTask, type Task, type TaskId, type TaskRepository,
  type TaskRequest, type TaskServiceDependencies, type Timestamp,
} from "../../src/index.ts";
import { at, request, taskId, without } from "./support.ts";

/** Keeps tasks in memory. The service must not replace any. */
class FakeRepository implements TaskRepository {
  readonly saved = new Map<TaskId, Task>();

  async add(task: Task): Promise<void> {
    if (this.saved.has(task.id)) throw new Error(`${task.id} is already used`);
    this.saved.set(task.id, task);
  }

  async find(id: TaskId): Promise<Task | undefined> {
    return this.saved.get(id);
  }

  async replace(): Promise<void> {
    assert.fail("replace was called");
  }
}

/** A service that gives the IDs 1, 2, 3, … and the times 10, 20, 30, … */
function setUp(changes: Partial<TaskServiceDependencies> = {}) {
  const repository = new FakeRepository();
  let ids = 0;
  let times = 0;
  const service = new TaskService({
    repository,
    newTaskId: () => taskId(++ids),
    now: () => at(++times * 10),
    ...changes,
  });
  return { service, saved: repository.saved, used: () => ({ ids, times }) };
}

test("a created task is saved and returned", async () => {
  const { service, saved } = setUp();
  const full = request({ acceptanceCriteria: ["Works in Safari"], constraints: ["Keep the API"] });
  const task = await service.create(full);
  assert.deepEqual(task, {
    id: taskId(1),
    request: full,
    executionMode: "sequential",
    status: "created",
    createdAt: at(10),
    updatedAt: at(10),
  });
  assert.deepEqual([...saved.values()], [task]);
  assert.ok(Object.isFrozen(task));
});

test("each task gets its own ID and time from the dependencies", async () => {
  const { service, saved, used } = setUp();
  const first = await service.create(request());
  const second = await service.create(request());
  assert.deepEqual([first.id, second.id], [taskId(1), taskId(2)]);
  assert.deepEqual([first.createdAt, second.createdAt], [at(10), at(20)]);
  assert.deepEqual([...saved.keys()], [taskId(1), taskId(2)]);
  assert.deepEqual(used(), { ids: 2, times: 2 });
});

test("the dependencies may be methods that use their own object", async () => {
  class Dependencies implements TaskServiceDependencies {
    readonly repository = new FakeRepository();
    count = 0;
    newTaskId() {
      return taskId(++this.count);
    }
    now() {
      return at(this.count);
    }
  }
  const task = await new TaskService(new Dependencies()).create(request());
  assert.deepEqual([task.id, task.createdAt], [taskId(1), at(1)]);
});

test("a task is sequential if the request names no execution mode", async () => {
  const { service } = setUp();
  assert.equal((await service.create(request())).executionMode, "sequential");
});

test("a task keeps the execution mode of the request", async () => {
  const { service } = setUp();
  for (const executionMode of ["sequential", "parallel", "hybrid"] as const) {
    const task = await service.create(request({ executionMode }));
    assert.equal(task.executionMode, executionMode);
  }
});

test("an invalid request is refused before anything else happens", async () => {
  const { service, saved, used } = setUp();
  for (const [wrong, path] of [
    [{ ...request(), id: "1" }, "id"],
    [{ ...request(), objective: " " }, "objective"],
    [without(request(), "requestedAt"), "requestedAt"],
    [{ ...request(), executionMode: "fast" }, "executionMode"],
    [{ ...request(), priority: 1 }, ""],
    [null, ""],
  ] as const) {
    await assert.rejects(service.create(wrong as TaskRequest), (error) => {
      assert.ok(error instanceof ZodError);
      assert.deepEqual(error.issues.map((issue) => issue.path.join(".")), [path]);
      return true;
    });
  }
  assert.equal(saved.size, 0);
  assert.deepEqual(used(), { ids: 0, times: 0 });
});

test("a wrong ID or time from a dependency is refused and not saved", async () => {
  const wrongId = setUp({ newTaskId: () => "1" as TaskId });
  await assert.rejects(wrongId.service.create(request()), ZodError);
  const wrongTime = setUp({ now: () => "today" as Timestamp });
  await assert.rejects(wrongTime.service.create(request()), ZodError);
  assert.equal(wrongId.saved.size + wrongTime.saved.size, 0);
});

test("an error while saving reaches the caller unchanged, without a second try", async () => {
  const error = new Error("The disk is full");
  const repository = new FakeRepository();
  let calls = 0;
  repository.add = () => {
    calls++;
    return Promise.reject(error);
  };
  const { service } = setUp({ repository });
  await assert.rejects(service.create(request()), (thrown) => thrown === error);
  assert.equal(calls, 1);
});

test("an ID that is already used does not replace the task that has it", async () => {
  const { service, saved } = setUp({ newTaskId: () => taskId(1) });
  const first = await service.create(request());
  await assert.rejects(service.create(request({ objective: "Other" })), /already used/);
  assert.deepEqual([...saved.values()], [first]);
});

test("a task is found by its ID", async () => {
  const { service } = setUp();
  await service.create(request());
  const second = await service.create(request({ objective: "Other" }));
  assert.deepEqual(await service.get(second.id), second);
});

test("a task that something else changed is given as it is now", async () => {
  const { service, saved } = setUp();
  const task = await service.create(request());
  const changed = transitionTask(task, { to: "validating" }, at(60));
  saved.set(task.id, changed);
  assert.deepEqual(await service.get(task.id), changed);
});

test("a task that does not exist gives an error that names its ID", async () => {
  const { service } = setUp();
  await service.create(request());
  await assert.rejects(service.get(taskId(9)), (error) => {
    assert.ok(error instanceof TaskNotFoundError);
    assert.equal(error.name, "TaskNotFoundError");
    assert.equal(error.taskId, taskId(9));
    assert.ok(error.message.includes(taskId(9)));
    return true;
  });
});

test("an error while reading is not taken for a missing task", async () => {
  const error = new Error("The disk is gone");
  const repository = new FakeRepository();
  repository.find = () => Promise.reject(error);
  const { service } = setUp({ repository });
  await assert.rejects(service.get(taskId()), (thrown) => thrown === error);
});

test("a service uses only the repository that it was given", async () => {
  const [one, two] = [setUp(), setUp()];
  const task = await one.service.create(request());
  assert.equal(two.saved.size, 0);
  await assert.rejects(two.service.get(task.id), TaskNotFoundError);
});
