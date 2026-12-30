// What the Core Engine needs from any storage: memory, files or a database. Nothing
// implements this yet. An implementation checks what it reads with the schemas of the models. If
// stored data is wrong, it throws an error of its own and not a ZodError, which means wrong input.
import type { SubtaskId, TaskId } from "../../core/primitives.ts";
import type { SubtaskPlan } from "../../core/tasks/subtask-plan.ts";
import type { Subtask } from "../../core/tasks/subtask.ts";
import type { Task } from "../../core/tasks/task.ts";

/**
 * What `replace` throws when something else changed the stored task or subtask first, and
 * `addPlan` when the task already has a plan.
 */
export class ConflictError extends Error {
  override readonly name = "ConflictError";
  readonly entityId: string;

  constructor(entityId: TaskId | SubtaskId) {
    super(`${entityId} was changed by something else. Read it again.`);
    this.entityId = entityId;
  }
}

export interface TaskRepository {
  /** Saves a new task. Fails if its ID is already used. */
  add(task: Task): Promise<void>;
  find(id: TaskId): Promise<Task | undefined>;
  /**
   * Saves `next` if every field of the stored task still equals `current`, and throws
   * ConflictError otherwise. Without this, the engine could overwrite a task that the user
   * just cancelled.
   */
  replace(current: Task, next: Task): Promise<void>;
}

export interface SubtaskRepository {
  /**
   * Saves all new subtasks of a task, or none of them. Throws ConflictError with the ID of the
   * task if it already has subtasks, also when two calls come at the same time. Fails if the ID
   * of a subtask is already used.
   */
  addPlan(plan: SubtaskPlan): Promise<void>;
  find(id: SubtaskId): Promise<Subtask | undefined>;
  /** Gives an empty list for a task that has no plan yet. */
  listByTask(taskId: TaskId): Promise<readonly Subtask[]>;
  /** Like `replace` of TaskRepository. */
  replace(current: Subtask, next: Subtask): Promise<void>;
}
