import { z } from "zod";
import {
  AgentIdSchema,
  SubtaskIdSchema,
  TaskIdSchema,
  TimestampSchema,
} from "../core/primitives.ts";
import {
  CancellationSchema,
  checkOrder,
  checkReason,
  FailureSchema,
  TERMINAL_STATUSES,
} from "../core/tasks/run-state.ts";

/**
 * How one attempt of one agent at one subtask ended. Whatever runs the agent makes it, and
 * nobody changes it afterwards. `subtaskId` and `attempt` together identify it.
 *
 * A failed attempt does not mean that the subtask failed: the Core Engine may try again.
 */
export const AgentResultSchema = z
  .strictObject({
    taskId: TaskIdSchema,
    subtaskId: SubtaskIdSchema,
    agentId: AgentIdSchema,
    /** The value of `attempts` of the subtask during this attempt. The first one is 1. */
    attempt: z.int().min(1),
    outcome: z.enum(TERMINAL_STATUSES),
    /** The final report of the agent, unchanged. Empty if there is none. */
    output: z.string(),
    failure: FailureSchema.exactOptional(),
    cancellation: CancellationSchema.exactOptional(),
    startedAt: TimestampSchema,
    finishedAt: TimestampSchema,
  })
  .superRefine((result, ctx) => {
    checkReason(result, result.outcome, ctx);
    checkOrder(result, ["startedAt", "finishedAt"], ctx);
  })
  .readonly();
export interface AgentResult extends z.infer<typeof AgentResultSchema> {}
