import { z } from "zod";
import { TaskIdSchema, type TaskId, type Timestamp } from "../primitives.ts";
import { DEFAULT_EXECUTION_MODE, ExecutionModeSchema } from "./execution-mode.ts";
import { checkRunState, runStateFields, type ResumeStatuses } from "./run-state.ts";
import { TaskRequestSchema, type TaskRequest } from "./task-request.ts";

export const TaskStatusSchema = z.enum([
  "created",
  "validating",
  "planning",
  "queued",
  "running",
  "waiting_approval",
  "blocked",
  "succeeded",
  "failed",
  "cancelled",
]);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

/**
 * A plan or a sensitive action can need approval. A task in the queue does nothing yet.
 * `blocked` can interrupt everything that `waiting_approval` can.
 */
export const TASK_RESUME_STATUSES = {
  waiting_approval: ["planning", "running"],
  blocked: ["planning", "queued", "running"],
} as const satisfies ResumeStatuses & Record<string, readonly TaskStatus[]>;

/**
 * One request that NEXUS works on. The Core Engine owns it: only the lifecycle functions
 * change its status, and the CLI and the Dashboard only read it.
 *
 * Its subtasks have their own status and point to it with `taskId`. Nothing here compares the
 * two, so the Core Engine must keep them in agreement.
 */
export const TaskSchema = z
  .strictObject({
    id: TaskIdSchema,
    request: TaskRequestSchema,
    /**
     * The ended task that this one tries again. An ended task itself never restarts. The schema
     * sees one task at a time, so the Core Engine must check that the other exists and has ended.
     */
    retryOf: TaskIdSchema.exactOptional(),
    /** The mode that is used, also when the request names none. */
    executionMode: ExecutionModeSchema,
    status: TaskStatusSchema,
    /** Only while paused: the status that was interrupted. */
    resumeStatus: z.enum(TASK_RESUME_STATUSES.blocked).exactOptional(),
    ...runStateFields,
  })
  .superRefine((task, ctx) => {
    const beforeStart = ["created", "validating", "planning", "queued"];
    checkRunState(task, { resumeStatuses: TASK_RESUME_STATUSES, beforeStart }, ctx);
    if (task.retryOf === task.id) {
      ctx.addIssue({ code: "custom", path: ["retryOf"], message: "A task cannot retry itself" });
    }
  })
  .readonly();
export interface Task extends z.infer<typeof TaskSchema> {}

/** Makes a task. The caller chooses the ID and the time, so the result is predictable. */
export function createTask(input: {
  readonly id: TaskId;
  readonly request: TaskRequest;
  readonly retryOf?: TaskId;
  readonly at: Timestamp;
}): Task {
  const { at, ...fields } = input;
  return TaskSchema.parse({
    ...fields,
    executionMode: input.request.executionMode ?? DEFAULT_EXECUTION_MODE,
    status: "created",
    createdAt: at,
    updatedAt: at,
  });
}
