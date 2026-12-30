// Changes the status of saved tasks and subtasks. The tables in core/lifecycle/ say which changes
// are possible. This adds what also needs the task or the other subtasks, and saves the change.
// It does not choose what should change next.
import {
  transitionSubtask, type SubtaskTransition,
} from "../../core/lifecycle/subtask-lifecycle.ts";
import { transitionTask, type TaskTransition } from "../../core/lifecycle/task-lifecycle.ts";
import type { Timestamp } from "../../core/primitives.ts";
import type { Subtask } from "../../core/tasks/subtask.ts";
import type { Task } from "../../core/tasks/task.ts";
import type {
  SubtaskRepository, TaskRepository,
} from "../../storage/interfaces/task-repository.ts";
import { LifecycleRuleError, TaskNotFoundError } from "./task-service-errors.ts";

/** Everything that the service needs from outside. Nothing has a default. */
export interface TaskLifecycleServiceDependencies {
  readonly tasks: TaskRepository;
  readonly subtasks: SubtaskRepository;
  readonly now: () => Timestamp;
}

/**
 * Both methods take the object as the caller last saw it, so that an old answer cannot change
 * what is newer. They throw InvalidTransitionError if the tables do not allow the change, ZodError
 * if its details are wrong, and LifecycleRuleError if the task or another subtask does not allow
 * it. Nothing is saved then. Errors of the repositories, such as ConflictError, reach the caller
 * unchanged.
 */
export class TaskLifecycleService {
  readonly #dependencies: TaskLifecycleServiceDependencies;

  constructor(dependencies: TaskLifecycleServiceDependencies) {
    this.#dependencies = dependencies;
  }

  /**
   * Changes the status of a task, saves it and gives it back. Changes no subtask, also when the
   * task ends.
   */
  async changeTask(current: Task, transition: TaskTransition): Promise<Task> {
    const { tasks, subtasks } = this.#dependencies;
    const next = transitionTask(current, transition, this.#dependencies.now());
    if (next.status === "queued" || next.status === "succeeded") {
      const plan = await subtasks.listByTask(next.id);
      if (plan.length === 0) {
        throw new LifecycleRuleError(next, "no_plan", "it has no saved plan");
      }
      const open = plan.filter(({ status }) => status !== "succeeded");
      if (next.status === "succeeded" && open.length > 0) {
        const details = open.map(({ id, status }) => `${id} is ${status}`).join(", ");
        throw new LifecycleRuleError(next, "subtasks_not_succeeded", details);
      }
    }
    await tasks.replace(current, next);
    return next;
  }

  /**
   * The same for a subtask. Changes neither its task nor other subtasks. Also throws
   * TaskNotFoundError if the subtask should run and its task does not exist.
   */
  async changeSubtask(current: Subtask, transition: SubtaskTransition): Promise<Subtask> {
    const { tasks, subtasks } = this.#dependencies;
    const next = transitionSubtask(current, transition, this.#dependencies.now());
    if (next.status === "ready") {
      const unmet = unmetDependencies(next, await subtasks.listByTask(next.taskId));
      if (unmet.length > 0) {
        throw new LifecycleRuleError(next, "dependencies_not_succeeded", unmet.join(", "));
      }
    }
    if (next.status === "running") {
      const task = await tasks.find(next.taskId);
      if (task === undefined) throw new TaskNotFoundError(next.taskId);
      if (task.status !== "running") {
        throw new LifecycleRuleError(next, "task_not_running", `${task.id} is ${task.status}`);
      }
    }
    await subtasks.replace(current, next);
    return next;
  }
}

/**
 * Says what each dependency is that has not succeeded. `succeeded` is final, so an empty list
 * stays true.
 */
function unmetDependencies({ dependsOn }: Subtask, plan: readonly Subtask[]): string[] {
  const statuses = new Map(plan.map(({ id, status }) => [id, status]));
  return dependsOn
    .filter((id) => statuses.get(id) !== "succeeded")
    .map((id) => `${id} is ${statuses.get(id) ?? "not saved"}`);
}
