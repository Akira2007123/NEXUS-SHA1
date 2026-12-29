// Fixed values for the tests. Nothing here reads the clock, random numbers, files or HOME.
import assert from "node:assert/strict";
import type { z } from "zod";
import * as nexus from "../../src/index.ts";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const requestId = (n = 1) => nexus.TaskRequestIdSchema.parse(`request_${uuid(n)}`);
export const taskId = (n = 1) => nexus.TaskIdSchema.parse(`task_${uuid(n)}`);
export const subtaskId = (n = 1) => nexus.SubtaskIdSchema.parse(`subtask_${uuid(n)}`);
export const agentId = (name = "software-developer") => nexus.AgentIdSchema.parse(name);

/** The moment `seconds` after the start of 2026. */
export const at = (seconds: number) =>
  nexus.TimestampSchema.parse(new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)).toISOString());

/** Checks that `value` is refused, and that the problem is reported at `path`, such as "a.0". */
export function assertRefused(schema: z.ZodType, value: unknown, path: string): void {
  const result = schema.safeParse(value);
  assert.equal(result.success, false, `accepted ${JSON.stringify(value)}`);
  const paths = result.error.issues.map((issue) => issue.path.join("."));
  assert.ok(paths.includes(path), `expected a problem at "${path}", got: ${paths.join(", ")}`);
}

/** A copy of `value` without one field. */
export function without(value: object, field: string): object {
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== field));
}

export const request = (fields: object = {}) =>
  nexus.TaskRequestSchema.parse({
    id: requestId(),
    objective: "Fix the export button",
    requestedAt: at(0),
    ...fields,
  });

export const newTask = () => nexus.createTask({ id: taskId(), request: request(), at: at(0) });

export const newSubtask = (n = 1, dependsOn: number[] = []) =>
  nexus.createSubtask({
    id: subtaskId(n),
    taskId: taskId(),
    agentId: agentId(),
    instructions: `Step ${n}`,
    dependsOn: dependsOn.map(subtaskId),
    at: at(0),
  });

export const failure = { code: "tests_failed", message: "2 tests failed" };
export const cancellation = { requestedBy: "user", reason: "No longer needed" } as const;
