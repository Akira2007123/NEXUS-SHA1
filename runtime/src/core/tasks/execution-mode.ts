import { z } from "zod";

/**
 * How the subtasks of a task run: one at a time, side by side, or a mix of both. This only
 * records the choice. Nothing runs in parallel yet.
 */
export const ExecutionModeSchema = z.enum(["sequential", "parallel", "hybrid"]);
export type ExecutionMode = z.infer<typeof ExecutionModeSchema>;

export const DEFAULT_EXECUTION_MODE: ExecutionMode = "sequential";
