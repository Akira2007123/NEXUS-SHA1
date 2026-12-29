import { z } from "zod";
import { TaskRequestIdSchema, TextSchema, TimestampSchema } from "../primitives.ts";
import { ExecutionModeSchema } from "./execution-mode.ts";

/**
 * What the user asked for. The interface that took the request (CLI or Dashboard) makes it,
 * and nobody changes it afterwards.
 */
export const TaskRequestSchema = z
  .strictObject({
    id: TaskRequestIdSchema,
    objective: TextSchema,
    acceptanceCriteria: z.array(TextSchema).readonly().exactOptional(),
    constraints: z.array(TextSchema).readonly().exactOptional(),
    /** Left out when the user has no preference. */
    executionMode: ExecutionModeSchema.exactOptional(),
    requestedAt: TimestampSchema,
  })
  .readonly();
export interface TaskRequest extends z.infer<typeof TaskRequestSchema> {}
