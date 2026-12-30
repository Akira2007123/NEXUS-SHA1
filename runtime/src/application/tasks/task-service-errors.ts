import type { TaskId } from "../../core/primitives.ts";
import type { TaskStatus } from "../../core/tasks/task.ts";

/** What the services throw when no task has this ID. */
export class TaskNotFoundError extends Error {
  override readonly name = "TaskNotFoundError";
  readonly taskId: TaskId;

  constructor(taskId: TaskId) {
    super(`${taskId} does not exist.`);
    this.taskId = taskId;
  }
}

/** What SubtaskPlanService throws when the task cannot get a plan now. */
export class TaskNotPlanningError extends Error {
  override readonly name = "TaskNotPlanningError";
  readonly taskId: TaskId;
  readonly status: TaskStatus;

  constructor(taskId: TaskId, status: TaskStatus) {
    super(`${taskId} is ${status}. Only a task that is planning can get a plan.`);
    this.taskId = taskId;
    this.status = status;
  }
}
