// The way of a task from its request to its saved plan, with the real files in global/agents/.
// The repositories are only in memory, so this does not show that a real storage is right.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ZodError } from "zod";
import {
  ConflictError, createSubtask, loadAgentRegistry, SubtaskPlanService, TaskNotPlanningError,
  TaskService, transitionTask, type AgentId, type Subtask, type SubtaskPlan,
  type SubtaskRepository, type Task, type TaskId, type TaskRepository,
} from "../../src/index.ts";
import { agentId, at, request, subtaskId, taskId } from "../unit/support.ts";

class MemoryTasks implements TaskRepository {
  readonly #tasks = new Map<TaskId, Task>();

  async add(task: Task): Promise<void> {
    assert.ok(!this.#tasks.has(task.id));
    this.#tasks.set(task.id, task);
  }

  async find(id: TaskId): Promise<Task | undefined> {
    return this.#tasks.get(id);
  }

  async replace(current: Task, next: Task): Promise<void> {
    if (this.#tasks.get(current.id) !== current) throw new ConflictError(current.id);
    this.#tasks.set(next.id, next);
  }
}

class MemorySubtasks implements SubtaskRepository {
  #subtasks: readonly Subtask[] = [];

  async addPlan(plan: SubtaskPlan): Promise<void> {
    const id = plan[0]!.taskId;
    if (this.#subtasks.some((subtask) => subtask.taskId === id)) throw new ConflictError(id);
    this.#subtasks = [...this.#subtasks, ...plan];
  }

  async find(): Promise<Subtask | undefined> {
    assert.fail("find was called");
  }

  async listByTask(id: TaskId): Promise<readonly Subtask[]> {
    return this.#subtasks.filter((subtask) => subtask.taskId === id);
  }

  async replace(): Promise<void> {
    assert.fail("replace was called");
  }
}

async function setUp() {
  const tasks = new MemoryTasks();
  const subtasks = new MemorySubtasks();
  const agents = await loadAgentRegistry();
  const service = new SubtaskPlanService({ tasks, subtasks, agents });
  const taskService =
    new TaskService({ repository: tasks, newTaskId: () => taskId(), now: () => at(1) });
  const task = await taskService.create(request());
  return { service, tasks, subtasks, agents, task };
}

/** One subtask for each agent, each waiting for the one before it. */
const planFor = (agentIds: AgentId[]) => agentIds.map((agentId, index) => createSubtask({
  id: subtaskId(index + 1),
  taskId: taskId(),
  agentId,
  instructions: `Do the work of ${agentId}`,
  dependsOn: index === 0 ? [] : [subtaskId(index)],
  at: at(2),
}));

test("a new task gets a plan for the six agents once it is planning", async () => {
  const { service, tasks, subtasks, agents, task } = await setUp();
  const plan = planFor(agents.list().map(({ id }) => id));
  assert.equal(plan.length, 6);
  await assert.rejects(service.save(task.id, plan), TaskNotPlanningError);

  const validating = transitionTask(task, { to: "validating" }, at(3));
  await tasks.replace(task, transitionTask(validating, { to: "planning" }, at(4)));
  assert.deepEqual(await subtasks.listByTask(task.id), []);
  assert.deepEqual(await service.save(task.id, plan), plan);
  assert.deepEqual(await subtasks.listByTask(task.id), plan);
  assert.equal((await tasks.find(task.id))?.status, "planning");
});

test("a plan for an agent that has no file is refused", async () => {
  const { service, tasks, subtasks, task } = await setUp();
  const validating = transitionTask(task, { to: "validating" }, at(3));
  await tasks.replace(task, transitionTask(validating, { to: "planning" }, at(4)));
  await assert.rejects(service.save(task.id, planFor([agentId("strategist")])), ZodError);
  assert.deepEqual(await subtasks.listByTask(task.id), []);
});
