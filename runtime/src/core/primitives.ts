// Small values that every model uses: IDs, times and text.
import { z } from "zod";

/**
 * An ID is its kind and a UUID, such as `task_3f2b8c1e-9d4a-4c6b-8e7f-0a1b2c3d4e5f`. It never
 * changes. It is also safe as a file name, because it can hold no path or space.
 */
const idPattern = (kind: string) =>
  new RegExp(`^${kind}_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`);

// The brands keep TypeScript from accepting, for example, a SubtaskId where a TaskId is needed.
export const TaskRequestIdSchema = z.string().regex(idPattern("request")).brand<"TaskRequestId">();
export type TaskRequestId = z.infer<typeof TaskRequestIdSchema>;

export const TaskIdSchema = z.string().regex(idPattern("task")).brand<"TaskId">();
export type TaskId = z.infer<typeof TaskIdSchema>;

export const SubtaskIdSchema = z.string().regex(idPattern("subtask")).brand<"SubtaskId">();
export type SubtaskId = z.infer<typeof SubtaskIdSchema>;

export const EventIdSchema = z.string().regex(idPattern("event")).brand<"EventId">();
export type EventId = z.infer<typeof EventIdSchema>;

/** The `name` of an agent in `global/agents/`, such as `code-reviewer`. */
export const AgentIdSchema = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).brand<"AgentId">();
export type AgentId = z.infer<typeof AgentIdSchema>;

/**
 * A moment in UTC, exactly as `Date.toISOString()` writes it. With one fixed form, comparing
 * two timestamps as text also compares them in time.
 */
export const TimestampSchema = z.iso.datetime({ precision: 3 }).brand<"Timestamp">();
export type Timestamp = z.infer<typeof TimestampSchema>;

/** Text that is more than spaces. Spaces around it are removed. */
export const TextSchema = z.string().trim().min(1);
