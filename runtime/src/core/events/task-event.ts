// What the event log says about a task. Each event is about one saved change of the task or of its
// subtasks. An event holds only IDs, times, numbers and fixed words. It never holds text that a
// person, an agent or a tool wrote, because such text can contain a secret. The task and the
// subtask have that text.
//
// An event is not an approval: leaving `waiting_approval` does not show that somebody approved.
import { z } from "zod";
import {
  EventIdSchema, SubtaskIdSchema, TaskIdSchema, TaskRequestIdSchema, TimestampSchema,
} from "../primitives.ts";
import { SubtaskStatusSchema } from "../tasks/subtask.ts";
import { TaskStatusSchema } from "../tasks/task.ts";

const common = {
  id: EventIdSchema,
  /** The form of the event. A saved event never changes, so another form needs another number. */
  version: z.literal(1),
  taskId: TaskIdSchema,
  /**
   * The time that the change has in the task or subtask. A plan has no time of its own, so there
   * it is the time just before the plan is saved. It is not the order of the events: two can have
   * the same time.
   */
  occurredAt: TimestampSchema,
};

/** An event of this kind says that the status changed, so the two must differ. */
function checkChange(change: { from: string; to: string }, ctx: z.RefinementCtx): void {
  if (change.from === change.to) {
    ctx.addIssue({ code: "custom", path: ["to"], message: "Must differ from `from`" });
  }
}

/**
 * Whether the lifecycle allows a change is not checked, so that an old event stays readable when
 * the lifecycle gets other rules.
 */
export const TaskEventSchema = z.discriminatedUnion("type", [
  z.strictObject({
    ...common,
    type: z.literal("task.created"),
    payload: z.strictObject({ requestId: TaskRequestIdSchema }).readonly(),
  }).readonly(),
  z.strictObject({
    ...common,
    type: z.literal("task.status_changed"),
    payload: z.strictObject({ from: TaskStatusSchema, to: TaskStatusSchema })
      .superRefine(checkChange).readonly(),
  }).readonly(),
  z.strictObject({
    ...common,
    type: z.literal("subtask.plan_saved"),
    payload: z.strictObject({ subtaskIds: z.array(SubtaskIdSchema).min(1).readonly() }).readonly(),
  }).readonly(),
  z.strictObject({
    ...common,
    type: z.literal("subtask.status_changed"),
    subtaskId: SubtaskIdSchema,
    payload: z.strictObject({
      from: SubtaskStatusSchema,
      to: SubtaskStatusSchema,
      /** `attempts` of the subtask after the change. */
      attempts: z.int().min(0),
    }).superRefine(checkChange).readonly(),
  }).readonly(),
]);
export type TaskEvent = z.infer<typeof TaskEventSchema>;
