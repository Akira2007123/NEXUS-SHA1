// What tasks and subtasks have in common: how they end, how they pause, and their times.
import { z } from "zod";
import { TextSchema, TimestampSchema } from "../primitives.ts";

/** Why something failed. Programs use `code`, people read `message`. */
export const FailureSchema = z
  .strictObject({
    code: z.string().regex(/^[a-z][a-z0-9_]*$/),
    message: TextSchema,
  })
  .readonly();
export interface Failure extends z.infer<typeof FailureSchema> {}

/** Who stopped something before it ended by itself. This is a decision, not a failure. */
export const CancellationSchema = z
  .strictObject({
    requestedBy: z.enum(["user", "system"]),
    reason: TextSchema.exactOptional(),
  })
  .readonly();
export interface Cancellation extends z.infer<typeof CancellationSchema> {}

/** The statuses that nothing can leave, for tasks and for subtasks. */
export const TERMINAL_STATUSES = ["succeeded", "failed", "cancelled"] as const;
export type TerminalStatus = (typeof TERMINAL_STATUSES)[number];

export function isTerminalStatus(status: string): status is TerminalStatus {
  return (TERMINAL_STATUSES as readonly string[]).includes(status);
}

/** The statuses that interrupt the work. The work then continues where it was, or ends. */
export type PauseStatus = "waiting_approval" | "blocked";

/** For each pause, the statuses that it can interrupt, and so the ones it can go back to. */
export type ResumeStatuses = { readonly [P in PauseStatus]: readonly string[] };

/**
 * Fields that a task and a subtask both have. checkRunState says when they are needed. A field
 * that is not needed is left out, never undefined, so that saving as JSON changes nothing.
 */
export const runStateFields = {
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
  /** When it first ran. */
  startedAt: TimestampSchema.exactOptional(),
  finishedAt: TimestampSchema.exactOptional(),
  failure: FailureSchema.exactOptional(),
  cancellation: CancellationSchema.exactOptional(),
};

/** Reports `field` if it is missing where it is needed, or present where it has no meaning. */
function checkPresence(
  value: object,
  field: string,
  needed: boolean,
  ctx: z.RefinementCtx,
): void {
  const present = (value as Record<string, unknown>)[field] !== undefined;
  if (present !== needed) {
    const message = needed ? "Needed for this status" : "Not allowed for this status";
    ctx.addIssue({ code: "custom", path: [field], message });
  }
}

/** Checks that the details of a failure or cancellation are there exactly when it happened. */
export function checkReason(value: object, status: string, ctx: z.RefinementCtx): void {
  checkPresence(value, "failure", status === "failed", ctx);
  checkPresence(value, "cancellation", status === "cancelled", ctx);
}

/** Checks that the times that are present do not go back. `fields` is their order. */
export function checkOrder(value: object, fields: readonly string[], ctx: z.RefinementCtx): void {
  let latest = "";
  for (const field of fields) {
    const time = (value as Record<string, string | undefined>)[field];
    if (time === undefined) continue;
    if (time < latest) {
      ctx.addIssue({ code: "custom", path: [field], message: "Earlier than the step before it" });
    }
    latest = time;
  }
}

interface RunState {
  readonly status: string;
  readonly resumeStatus?: string | undefined;
}

/**
 * Checks that the fields of a task or subtask fit its status. `beforeStart` lists the
 * statuses in which it can never have run.
 */
export function checkRunState(
  value: RunState,
  rules: { resumeStatuses: ResumeStatuses; beforeStart: readonly string[] },
  ctx: z.RefinementCtx,
): void {
  const { status, resumeStatus } = value;
  const paused = status === "waiting_approval" || status === "blocked";
  checkPresence(value, "resumeStatus", paused, ctx);
  if (paused && resumeStatus !== undefined) {
    if (!rules.resumeStatuses[status].includes(resumeStatus)) {
      const message = `${status} cannot interrupt ${resumeStatus}`;
      ctx.addIssue({ code: "custom", path: ["resumeStatus"], message });
    }
  }

  // While paused, the interrupted status says whether it ran.
  const step = paused ? resumeStatus : status;
  if (step === "running" || step === "succeeded") checkPresence(value, "startedAt", true, ctx);
  if (step !== undefined && rules.beforeStart.includes(step)) {
    checkPresence(value, "startedAt", false, ctx);
  }

  checkPresence(value, "finishedAt", isTerminalStatus(status), ctx);
  checkReason(value, status, ctx);
  checkOrder(value, ["createdAt", "startedAt", "finishedAt", "updatedAt"], ctx);
}
