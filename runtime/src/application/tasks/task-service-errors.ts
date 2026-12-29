import type { TaskId } from "../../core/primitives.ts";

/** What `get` throws when no task has this ID. */
export class TaskNotFoundError extends Error {
  override readonly name = "TaskNotFoundError";
  readonly taskId: TaskId;

  constructor(taskId: TaskId) {
    super(`${taskId} does not exist.`);
    this.taskId = taskId;
  }
}
