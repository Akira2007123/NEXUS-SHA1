// The mechanism behind both lifecycles. The rules themselves are in task-lifecycle.ts and
// subtask-lifecycle.ts.
import { TimestampSchema, type Timestamp } from "../primitives.ts";
import {
  isTerminalStatus,
  type Cancellation,
  type Failure,
  type TerminalStatus,
} from "../tasks/run-state.ts";

/** For each status, the statuses that may follow it. */
export type TransitionRules<S extends string> = { readonly [From in S]: readonly S[] };

/** A requested change of status. A failure must say why, and a cancellation who wanted it. */
export type Transition<S extends string> =
  | { readonly to: Exclude<S, "failed" | "cancelled"> }
  | { readonly to: "failed"; readonly failure: Failure }
  | { readonly to: "cancelled"; readonly cancellation: Cancellation };

export class InvalidTransitionError extends Error {
  override readonly name = "InvalidTransitionError";
  readonly entityId: string;
  readonly from: string;
  readonly to: string;
  readonly allowed: readonly string[];

  constructor(entityId: string, from: string, to: string, allowed: readonly string[]) {
    super(`${entityId} cannot go from ${from} to ${to}. Allowed: ${allowed.join(", ") || "none"}.`);
    this.entityId = entityId;
    this.from = from;
    this.to = to;
    this.allowed = allowed;
  }
}

interface Entity<S extends string> {
  readonly id: string;
  readonly status: S;
  readonly resumeStatus?: S | undefined;
  readonly updatedAt: Timestamp;
  readonly startedAt?: Timestamp | undefined;
}

/** The statuses that may follow now. After a pause, the work can only go on where it was. */
export function nextStatuses<S extends string>(
  entity: Entity<S>,
  rules: TransitionRules<S>,
): readonly S[] {
  const next = rules[entity.status];
  if (entity.resumeStatus === undefined) return [...next];
  return next.filter((status) => status === entity.resumeStatus || isTerminalStatus(status));
}

/**
 * Gives the fields of `entity` after the transition, or throws InvalidTransitionError. The
 * caller checks them against the schema of the model.
 */
export function applyTransition<S extends string>(
  entity: Entity<S>,
  transition: Transition<S>,
  at: Timestamp,
  rules: TransitionRules<S>,
): object {
  const to: S | TerminalStatus = transition.to;
  const allowed = nextStatuses(entity, rules);
  if (!(allowed as readonly string[]).includes(to)) {
    throw new InvalidTransitionError(entity.id, entity.status, to, allowed);
  }

  const { resumeStatus: _, ...kept } = entity;
  // The clock of a computer can be set back. The history of a task cannot.
  const time = TimestampSchema.parse(at);
  const now = time > entity.updatedAt ? time : entity.updatedAt;
  return {
    ...kept,
    status: to,
    updatedAt: now,
    ...((to === "waiting_approval" || to === "blocked") && { resumeStatus: entity.status }),
    ...(to === "running" && { startedAt: entity.startedAt ?? now }),
    ...(isTerminalStatus(to) && { finishedAt: now }),
    ...("failure" in transition && { failure: transition.failure }),
    ...("cancellation" in transition && { cancellation: transition.cancellation }),
  };
}
