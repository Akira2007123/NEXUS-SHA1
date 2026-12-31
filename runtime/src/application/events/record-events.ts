// Writes an event for each change that is saved. The services do not know about this: they get
// repositories that do the same as before, and then add the event. A change and its event are two
// saves, so the program can stop in between. Then the change has no event.
import { TaskEventSchema, type TaskEvent } from "../../core/events/task-event.ts";
import type { EventId, Timestamp } from "../../core/primitives.ts";
import type { EventRepository } from "../../storage/interfaces/event-repository.ts";
import type {
  SubtaskRepository, TaskRepository,
} from "../../storage/interfaces/task-repository.ts";

/** Everything that this needs from outside. Nothing has a default. */
export interface EventLogDependencies {
  readonly tasks: TaskRepository;
  readonly subtasks: SubtaskRepository;
  readonly events: EventRepository;
  /** Gives an ID that no event has yet. */
  readonly newEventId: () => EventId;
  readonly now: () => Timestamp;
}

/**
 * The change is saved, but its event may be missing. `cause` is the error of the EventRepository,
 * and it can hold a secret, such as the address of a database. Do not repeat the change. To repair
 * the log, read `listByTask`, and append `event` if no event there is equal to it.
 */
export class EventAppendError extends Error {
  override readonly name = "EventAppendError";
  readonly event: TaskEvent;

  constructor(event: TaskEvent, cause: unknown) {
    super(`A change of ${event.taskId} is saved, but its event ${event.id} may be missing.`,
      { cause });
    this.event = event;
  }
}

/** Gives the two repositories that the services must use, so that each change gets its event. */
export function recordEvents(dependencies: EventLogDependencies): {
  readonly tasks: TaskRepository;
  readonly subtasks: SubtaskRepository;
} {
  const { tasks, subtasks, events } = dependencies;

  /**
   * The event is made and checked first, so that after the change only `append` can fail. It is
   * saved last, so that it never tells of a change that did not happen.
   */
  async function save(fields: object, change: () => Promise<void>): Promise<void> {
    const event = TaskEventSchema.parse({ id: dependencies.newEventId(), version: 1, ...fields });
    await change();
    try {
      await events.append(event);
    } catch (cause) {
      throw new EventAppendError(event, cause);
    }
  }

  // Each event takes its fields one by one, so that no text of a task or subtask gets into it.
  return {
    tasks: {
      find: (id) => tasks.find(id),
      add: (task) => save({
        type: "task.created",
        taskId: task.id,
        occurredAt: task.createdAt,
        payload: { requestId: task.request.id },
      }, () => tasks.add(task)),
      replace: (current, next) => save({
        type: "task.status_changed",
        taskId: next.id,
        occurredAt: next.updatedAt,
        payload: { from: current.status, to: next.status },
      }, () => tasks.replace(current, next)),
    },
    subtasks: {
      find: (id) => subtasks.find(id),
      listByTask: (id) => subtasks.listByTask(id),
      addPlan: async (plan) => save({
        type: "subtask.plan_saved",
        // A plan has one task. An empty one has none, and then the event is refused.
        taskId: plan[0]?.taskId,
        occurredAt: dependencies.now(),
        payload: { subtaskIds: plan.map(({ id }) => id) },
      }, () => subtasks.addPlan(plan)),
      replace: (current, next) => save({
        type: "subtask.status_changed",
        taskId: next.taskId,
        subtaskId: next.id,
        occurredAt: next.updatedAt,
        payload: { from: current.status, to: next.status, attempts: next.attempts },
      }, () => subtasks.replace(current, next)),
    },
  };
}
