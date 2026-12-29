import { z } from "zod";
import {
  AgentIdSchema,
  SubtaskIdSchema,
  TaskIdSchema,
  TextSchema,
  type AgentId,
  type SubtaskId,
  type TaskId,
  type Timestamp,
} from "../primitives.ts";
import { checkRunState, runStateFields, type ResumeStatuses } from "./run-state.ts";

export const SubtaskStatusSchema = z.enum([
  "pending",
  "ready",
  "running",
  "waiting_approval",
  "succeeded",
  "failed",
  "blocked",
  "cancelled",
]);
export type SubtaskStatus = z.infer<typeof SubtaskStatusSchema>;

/**
 * Approval can be needed before the agent starts or while it works. `blocked` can interrupt
 * everything that `waiting_approval` can.
 */
export const SUBTASK_RESUME_STATUSES = {
  waiting_approval: ["ready", "running"],
  blocked: ["pending", "ready", "running"],
} as const satisfies ResumeStatuses & Record<string, readonly SubtaskStatus[]>;

/**
 * One step of a task, for one agent. The planner makes it. After that the Core Engine owns
 * it, and only the lifecycle functions change its status.
 */
export const SubtaskSchema = z
  .strictObject({
    id: SubtaskIdSchema,
    taskId: TaskIdSchema,
    agentId: AgentIdSchema,
    instructions: TextSchema,
    /**
     * The subtasks of the same task that must succeed before this one is ready. Empty if there
     * are none. The lifecycle sees one subtask at a time, so the Core Engine must check this.
     */
    dependsOn: z.array(SubtaskIdSchema).readonly(),
    /** How many times an agent started on this. More than 1 means that it was tried again. */
    attempts: z.int().min(0),
    status: SubtaskStatusSchema,
    /** Only while paused: the status that was interrupted. */
    resumeStatus: z.enum(SUBTASK_RESUME_STATUSES.blocked).exactOptional(),
    ...runStateFields,
  })
  .superRefine((subtask, ctx) => {
    const rules = { resumeStatuses: SUBTASK_RESUME_STATUSES, beforeStart: ["pending"] };
    checkRunState(subtask, rules, ctx);
    if (subtask.attempts > 0 !== (subtask.startedAt !== undefined)) {
      const message = "Must be above 0 exactly when startedAt is present";
      ctx.addIssue({ code: "custom", path: ["attempts"], message });
    }
    subtask.dependsOn.forEach((id, index) => {
      if (id === subtask.id || subtask.dependsOn.indexOf(id) !== index) {
        const message = id === subtask.id ? "A subtask cannot wait for itself" : "Listed twice";
        ctx.addIssue({ code: "custom", path: ["dependsOn", index], message });
      }
    });
  })
  .readonly();
export interface Subtask extends z.infer<typeof SubtaskSchema> {}

/** Makes a subtask. The caller chooses the ID and the time, so the result is predictable. */
export function createSubtask(input: {
  readonly id: SubtaskId;
  readonly taskId: TaskId;
  readonly agentId: AgentId;
  readonly instructions: string;
  readonly dependsOn: readonly SubtaskId[];
  readonly at: Timestamp;
}): Subtask {
  const { at, ...fields } = input;
  return SubtaskSchema.parse({
    ...fields,
    attempts: 0,
    status: "pending",
    createdAt: at,
    updatedAt: at,
  });
}
