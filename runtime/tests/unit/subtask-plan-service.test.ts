import assert from "node:assert/strict";
import { test } from "node:test";
import { ZodError } from "zod";
import {
  AgentRegistry, ConflictError, SubtaskPlanService, SubtaskStatusSchema, TaskNotFoundError,
  TaskNotPlanningError, TaskStatusSchema, transitionSubtask, transitionTask, type Subtask,
  type SubtaskPlan, type SubtaskRepository, type SubtaskStatus, type Task, type TaskId,
  type TaskRepository, type TaskStatus,
} from "../../src/index.ts";
import { agentId, at, cancellation, failure, newSubtask, newTask, taskId } from "./support.ts";

/** Keeps tasks in memory. The service must not add or replace any. */
class FakeTasks implements TaskRepository {
  readonly saved = new Map<TaskId, Task>();

  async add(): Promise<void> {
    assert.fail("add was called");
  }

  async find(id: TaskId): Promise<Task | undefined> {
    return this.saved.get(id);
  }

  async replace(): Promise<void> {
    assert.fail("replace was called");
  }
}

/** Keeps one plan for each task in memory. The service must only add plans. */
class FakeSubtasks implements SubtaskRepository {
  readonly plans: SubtaskPlan[] = [];
  calls = 0;

  async addPlan(plan: SubtaskPlan): Promise<void> {
    this.calls++;
    const id = plan[0]!.taskId;
    if (this.plans.some((other) => other[0]!.taskId === id)) throw new ConflictError(id);
    this.plans.push(plan);
  }

  async find(): Promise<Subtask | undefined> {
    assert.fail("find was called");
  }

  async listByTask(): Promise<readonly Subtask[]> {
    assert.fail("listByTask was called");
  }

  async replace(): Promise<void> {
    assert.fail("replace was called");
  }
}

/** A task that went through these statuses after `created`. */
const taskAfter = (...way: TaskStatus[]) => way.reduce((task, to) => transitionTask(task,
  to === "failed" ? { to, failure } : to === "cancelled" ? { to, cancellation } : { to }, at(1)),
newTask());

/** The same for a subtask and `pending`. */
const subtaskAfter = (n: number, ...way: SubtaskStatus[]) => way.reduce((subtask, to) =>
  transitionSubtask(subtask, to === "failed" ? { to, failure }
    : to === "cancelled" ? { to, cancellation } : { to }, at(1)), newSubtask(n));

const agents = new AgentRegistry([{
  id: agentId(),
  description: "Changes code",
  tools: ["Read"],
  instructions: "Work.",
}], { [agentId()]: ["implement_change"] });

/** A service with one task, which is `planning` unless the test needs something else. */
function setUp(task = taskAfter("validating", "planning")) {
  const tasks = new FakeTasks();
  tasks.saved.set(task.id, task);
  const subtasks = new FakeSubtasks();
  return { service: new SubtaskPlanService({ tasks, subtasks, agents }), tasks, subtasks, task };
}

/** Checks that the plan is refused with problems at exactly these paths, and nothing is saved. */
async function assertPlanRefused(plan: unknown, paths: string[], messages: RegExp[] = []) {
  const { service, subtasks } = setUp();
  await assert.rejects(service.save(taskId(), plan as SubtaskPlan), (error) => {
    assert.ok(error instanceof ZodError);
    assert.deepEqual(error.issues.map((issue) => issue.path.join(".")), paths);
    messages.forEach((message, index) => assert.match(error.issues[index]!.message, message));
    return true;
  });
  assert.equal(subtasks.calls, 0);
}

test("a plan is saved once, as a whole and in its order, and given back", async () => {
  const { service, tasks, subtasks, task } = setUp();
  const plan = [newSubtask(3, [1, 2]), newSubtask(1), newSubtask(2, [1])];
  const saved = await service.save(taskId(), plan);
  assert.deepEqual(saved, plan);
  assert.deepEqual(subtasks.plans, [plan]);
  assert.equal(subtasks.calls, 1);
  assert.ok(Object.isFrozen(saved));
  assert.deepEqual([...tasks.saved.values()], [task]);
});

test("what is saved and given back is the checked copy of the plan", async () => {
  const { service, subtasks } = setUp();
  const plan = [{ ...newSubtask(1), instructions: "  Step 1\n" }];
  const saved = await service.save(taskId(), plan);
  plan[0]!.instructions = "Something else";
  plan.push(newSubtask(2));
  assert.deepEqual(saved, [newSubtask(1)]);
  assert.deepEqual(subtasks.plans, [[newSubtask(1)]]);
});

test("a plan for a task that does not exist is refused", async () => {
  const { service, subtasks } = setUp();
  await assert.rejects(service.save(taskId(9), [newSubtask()]), (error) => {
    assert.ok(error instanceof TaskNotFoundError);
    assert.equal(error.taskId, taskId(9));
    return true;
  });
  assert.equal(subtasks.calls, 0);
});

test("only a task that is planning can get a plan", async () => {
  const planning = ["validating", "planning"] as const;
  const running = [...planning, "queued", "running"] as const;
  const refused = new Set<TaskStatus>();
  for (const way of [
    [], ["validating"], [...planning, "queued"], running,
    [...planning, "waiting_approval"], [...running, "waiting_approval"],
    [...planning, "blocked"], [...planning, "queued", "blocked"], [...running, "blocked"],
    [...running, "succeeded"], [...planning, "failed"], [...planning, "cancelled"],
  ] as TaskStatus[][]) {
    const { service, subtasks, task } = setUp(taskAfter(...way));
    await assert.rejects(service.save(taskId(), [newSubtask()]), (error) => {
      assert.ok(error instanceof TaskNotPlanningError);
      assert.equal(error.name, "TaskNotPlanningError");
      assert.deepEqual([error.taskId, error.status], [task.id, task.status]);
      assert.ok(error.message.includes(task.id) && error.message.includes(task.status));
      return true;
    });
    assert.equal(subtasks.calls, 0);
    refused.add(task.status);
  }
  const others = TaskStatusSchema.options.filter((status) => status !== "planning");
  assert.deepEqual(refused, new Set(others));
});

test("a wrong task is the error, even if the plan is wrong too", async () => {
  const { service } = setUp(taskAfter("cancelled"));
  await assert.rejects(service.save(taskId(), []), TaskNotPlanningError);
  await assert.rejects(service.save(taskId(9), []), TaskNotFoundError);
});

test("a plan that does not fit the schema is refused", async () => {
  await assertPlanRefused([], [""]);
  await assertPlanRefused(null, [""]);
  await assertPlanRefused([null], ["0"]);
  await assertPlanRefused([newSubtask(1, [2]), newSubtask(2, [1])], [""]);
});

test("a plan for another task is refused, with one problem for the whole plan", async () => {
  const other = [newSubtask(1), newSubtask(2)].map((one) => ({ ...one, taskId: taskId(2) }));
  await assertPlanRefused(other, ["0.taskId"], [new RegExp(`${taskId(2)}.*${taskId()}`)]);
  await assertPlanRefused([newSubtask(1), other[1]], ["1.taskId"]);
});

test("a plan with a subtask that is not pending is refused and not repaired", async () => {
  const refused = new Set<SubtaskStatus>();
  for (const way of [
    ["ready"], ["ready", "running"], ["ready", "waiting_approval"], ["blocked"],
    ["ready", "running", "succeeded"], ["ready", "failed"], ["cancelled"],
  ] as SubtaskStatus[][]) {
    const subtask = subtaskAfter(2, ...way);
    await assertPlanRefused([newSubtask(1), subtask], ["1.status"], [new RegExp(subtask.status)]);
    refused.add(subtask.status);
  }
  const others = SubtaskStatusSchema.options.filter((status) => status !== "pending");
  assert.deepEqual(refused, new Set(others));
});

test("a plan with an agent that is not registered is refused", async () => {
  for (const name of ["strategist", "constructor"]) {
    const wrong = { ...newSubtask(2), agentId: agentId(name) };
    await assertPlanRefused([newSubtask(1), wrong], ["1.agentId"], [new RegExp(name)]);
  }
});

test("all problems of a plan are reported together", async () => {
  const wrong = { taskId: taskId(2), agentId: agentId("strategist") };
  await assertPlanRefused([
    { ...subtaskAfter(1, "ready"), ...wrong },
    { ...newSubtask(2, [9]), ...wrong },
  ], ["1.dependsOn.0", "0.taskId", "0.status", "0.agentId", "1.agentId"]);
});

test("an error of a repository reaches the caller unchanged, without a second try", async () => {
  const error = new Error("The disk is gone");
  const reading = setUp();
  let reads = 0;
  reading.tasks.find = () => {
    reads++;
    return Promise.reject(error);
  };
  await assert.rejects(reading.service.save(taskId(), [newSubtask()]), (e) => e === error);
  assert.deepEqual([reads, reading.subtasks.calls], [1, 0]);

  const writing = setUp();
  let writes = 0;
  writing.subtasks.addPlan = () => {
    writes++;
    return Promise.reject(error);
  };
  await assert.rejects(writing.service.save(taskId(), [newSubtask()]), (e) => e === error);
  assert.equal(writes, 1);
});

test("a second plan is refused by the repository, and the first one stays", async () => {
  const { service, subtasks } = setUp();
  const first = await service.save(taskId(), [newSubtask(1)]);
  for (const plan of [[newSubtask(2)], first]) {
    await assert.rejects(service.save(taskId(), plan), (error) => {
      assert.ok(error instanceof ConflictError);
      assert.equal(error.entityId, taskId());
      return true;
    });
  }
  assert.equal(subtasks.calls, 3);
  assert.deepEqual(subtasks.plans, [first]);
});

test("a task that is cancelled while its plan is saved stays cancelled", async () => {
  // Nothing can prevent this: tasks and subtasks are saved one by one.
  const { service, tasks, subtasks, task } = setUp();
  const cancelled = transitionTask(task, { to: "cancelled", cancellation }, at(2));
  const { addPlan } = subtasks;
  subtasks.addPlan = async (plan) => {
    tasks.saved.set(task.id, cancelled);
    await addPlan.call(subtasks, plan);
  };
  assert.deepEqual(await service.save(taskId(), [newSubtask()]), [newSubtask()]);
  assert.deepEqual(tasks.saved.get(task.id), cancelled);
});
