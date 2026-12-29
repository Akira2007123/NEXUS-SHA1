import type { Timestamp } from "../primitives.ts";
import {
  SUBTASK_RESUME_STATUSES,
  SubtaskSchema,
  type Subtask,
  type SubtaskStatus,
} from "../tasks/subtask.ts";
import {
  applyTransition,
  nextStatuses,
  type Transition,
  type TransitionRules,
} from "./transition.ts";

/**
 * Every allowed change of a subtask. To try again after a failed attempt, a subtask goes from
 * running back to ready. It becomes failed only when nobody will try again.
 */
const SUBTASK_TRANSITIONS: TransitionRules<SubtaskStatus> = {
  pending: ["ready", "blocked", "cancelled"],
  ready: ["running", "waiting_approval", "blocked", "failed", "cancelled"],
  running: ["ready", "succeeded", "waiting_approval", "blocked", "failed", "cancelled"],
  waiting_approval: [...SUBTASK_RESUME_STATUSES.waiting_approval, "failed", "cancelled"],
  blocked: [...SUBTASK_RESUME_STATUSES.blocked, "failed", "cancelled"],
  succeeded: [],
  failed: [],
  cancelled: [],
};

export type SubtaskTransition = Transition<SubtaskStatus>;

/** The statuses that this subtask may go to now. Empty when it has ended. */
export function nextSubtaskStatuses(subtask: Subtask): readonly SubtaskStatus[] {
  return nextStatuses(subtask, SUBTASK_TRANSITIONS);
}

/** Gives the subtask after the transition, or throws InvalidTransitionError. Saves nothing. */
export function transitionSubtask(
  subtask: Subtask,
  transition: SubtaskTransition,
  at: Timestamp,
): Subtask {
  const next = applyTransition(subtask, transition, at, SUBTASK_TRANSITIONS);
  const starts = subtask.status === "ready" && transition.to === "running";
  return SubtaskSchema.parse({ ...next, attempts: subtask.attempts + (starts ? 1 : 0) });
}
