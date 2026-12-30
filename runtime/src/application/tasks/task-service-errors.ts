import type { SubtaskId, TaskId } from "../../core/primitives.ts";
import type { Subtask } from "../../core/tasks/subtask.ts";
import type { Task, TaskStatus } from "../../core/tasks/task.ts";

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

/**
 * What TaskLifecycleService throws when the tables allow the change, but the task or another
 * subtask does not allow it now. InvalidTransitionError means that the tables do not allow it.
 */
export class LifecycleRuleError extends Error {
  override readonly name = "LifecycleRuleError";
  /** The task or subtask that should have changed. The message says what is in its way. */
  readonly entityId: TaskId | SubtaskId;
  readonly reason:
    | "no_plan"
    | "subtasks_not_succeeded"
    | "dependencies_not_succeeded"
    | "task_not_running";

  /** `next` is what the task or subtask would have become. */
  constructor(next: Task | Subtask, reason: LifecycleRuleError["reason"], details: string) {
    super(`${next.id} cannot be ${next.status} now: ${details}.`);
    this.entityId = next.id;
    this.reason = reason;
  }
}
