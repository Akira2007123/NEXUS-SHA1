// Creates tasks and gives them back. The rules of a task are in core/, and how it is saved is up
// to the repository. This only brings the two together.
import type { TaskId, Timestamp } from "../../core/primitives.ts";
import { TaskRequestSchema, type TaskRequest } from "../../core/tasks/task-request.ts";
import { createTask, type Task } from "../../core/tasks/task.ts";
import type { TaskRepository } from "../../storage/interfaces/task-repository.ts";
import { TaskNotFoundError } from "./task-service-errors.ts";

/** Everything that the service needs from outside. Nothing has a default. */
export interface TaskServiceDependencies {
  readonly repository: TaskRepository;
  /** Gives an ID that no task has yet. */
  readonly newTaskId: () => TaskId;
  readonly now: () => Timestamp;
}

export class TaskService {
  readonly #dependencies: TaskServiceDependencies;

  constructor(dependencies: TaskServiceDependencies) {
    this.#dependencies = dependencies;
  }

  /**
   * Makes a task for the request, saves it and gives it back. Throws ZodError if the request is
   * not valid. Errors of the repository reach the caller unchanged.
   */
  async create(request: TaskRequest): Promise<Task> {
    const dependencies = this.#dependencies;
    // Checked first, so that a wrong request uses no ID.
    const checked = TaskRequestSchema.parse(request);
    const task = createTask({
      id: dependencies.newTaskId(),
      request: checked,
      at: dependencies.now(),
    });
    await dependencies.repository.add(task);
    return task;
  }

  /** Throws TaskNotFoundError if there is no such task. */
  async get(id: TaskId): Promise<Task> {
    const task = await this.#dependencies.repository.find(id);
    if (task === undefined) throw new TaskNotFoundError(id);
    return task;
  }
}
