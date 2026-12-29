import type { Timestamp } from "../primitives.ts";
import { TASK_RESUME_STATUSES, TaskSchema, type Task, type TaskStatus } from "../tasks/task.ts";
import {
  applyTransition,
  nextStatuses,
  type Transition,
  type TransitionRules,
} from "./transition.ts";

/**
 * Every allowed change of a task. A task that has ended never changes again: to try it
 * again, make a new task with `retryOf`.
 */
const TASK_TRANSITIONS: TransitionRules<TaskStatus> = {
  created: ["validating", "cancelled"],
  validating: ["planning", "failed", "cancelled"],
  planning: ["queued", "waiting_approval", "blocked", "failed", "cancelled"],
  queued: ["running", "blocked", "failed", "cancelled"],
  running: ["succeeded", "waiting_approval", "blocked", "failed", "cancelled"],
  waiting_approval: [...TASK_RESUME_STATUSES.waiting_approval, "failed", "cancelled"],
  blocked: [...TASK_RESUME_STATUSES.blocked, "failed", "cancelled"],
  succeeded: [],
  failed: [],
  cancelled: [],
};

export type TaskTransition = Transition<TaskStatus>;

/** The statuses that this task may go to now. Empty when it has ended. */
export function nextTaskStatuses(task: Task): readonly TaskStatus[] {
  return nextStatuses(task, TASK_TRANSITIONS);
}

/** Gives the task after the transition, or throws InvalidTransitionError. Saves nothing. */
export function transitionTask(task: Task, transition: TaskTransition, at: Timestamp): Task {
  return TaskSchema.parse(applyTransition(task, transition, at, TASK_TRANSITIONS));
}
