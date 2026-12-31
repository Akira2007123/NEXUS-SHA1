// What the Core Engine needs from any storage of events. Nothing implements this yet. What
// task-repository.ts says about checking stored data also holds here.
import type { TaskEvent } from "../../core/events/task-event.ts";
import type { TaskId } from "../../core/primitives.ts";

/** Events are only added. Nothing can change or remove one. */
export interface EventRepository {
  /**
   * Saves one new event after every event that its task already has. Once this is done, every
   * later `listByTask` has the event. Fails if the ID is already used, also when two calls come at
   * the same time. After any other error, the event may still have been saved.
   */
  append(event: TaskEvent): Promise<void>;
  /**
   * Gives all events of a task in the order in which they were saved, or an empty list. A later
   * call gives the same events in the same places, and new ones only behind them.
   */
  listByTask(taskId: TaskId): Promise<readonly TaskEvent[]>;
}
