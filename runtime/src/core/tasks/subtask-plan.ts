import { z } from "zod";
import type { SubtaskId } from "../primitives.ts";
import { SubtaskSchema, type Subtask } from "./subtask.ts";

/**
 * All subtasks of one task. Together they must be possible to finish: every dependency is in
 * the plan, and no subtasks wait for each other in a circle. The order of the list means
 * nothing. Only `dependsOn` does.
 *
 * This does not look at statuses. Whether a subtask may start is for the Core Engine to decide.
 */
export const SubtaskPlanSchema = z
  .array(SubtaskSchema)
  .min(1)
  .superRefine((plan, ctx) => {
    const byId = new Map(plan.map((subtask) => [subtask.id, subtask]));
    const seen = new Set<SubtaskId>();
    let complete = true;
    plan.forEach((subtask, index) => {
      if (seen.has(subtask.id)) {
        complete = false;
        ctx.addIssue({ code: "custom", path: [index, "id"], message: "Used twice in this plan" });
      }
      seen.add(subtask.id);
      if (subtask.taskId !== plan[0]?.taskId) {
        const message = "Belongs to another task than the first subtask";
        ctx.addIssue({ code: "custom", path: [index, "taskId"], message });
      }
      subtask.dependsOn.forEach((id, position) => {
        if (!byId.has(id)) {
          complete = false;
          const path = [index, "dependsOn", position];
          ctx.addIssue({ code: "custom", path, message: `${id} is not in this plan` });
        }
      });
    });

    const circle = complete ? findCircle(byId) : [];
    if (circle.length > 0) {
      const message = `These subtasks wait for each other: ${circle.join(" -> ")}`;
      ctx.addIssue({ code: "custom", path: [], message });
    }
  })
  .readonly();
export type SubtaskPlan = z.infer<typeof SubtaskPlanSchema>;

/** Finds subtasks that wait for each other. Needs every dependency to be in `byId`. */
function findCircle(byId: ReadonlyMap<SubtaskId, Subtask>): SubtaskId[] {
  // Take away every subtask that could run, until nothing changes. What is left can never run.
  const waitingFor = new Map([...byId].map(([id, subtask]) => [id, subtask.dependsOn.length]));
  const dependents = new Map<SubtaskId, SubtaskId[]>([...byId.keys()].map((id) => [id, []]));
  for (const [id, { dependsOn }] of byId) {
    for (const needed of dependsOn) dependents.get(needed)?.push(id);
  }
  const free = [...byId.keys()].filter((id) => waitingFor.get(id) === 0);
  for (let id = free.pop(); id !== undefined; id = free.pop()) {
    waitingFor.delete(id);
    for (const dependent of dependents.get(id) ?? []) {
      const left = (waitingFor.get(dependent) ?? 0) - 1;
      waitingFor.set(dependent, left);
      if (left === 0) free.push(dependent);
    }
  }

  // Everything left waits for something else that is left, so following that comes back to a
  // subtask that was already on the way. The circle starts there.
  const way: SubtaskId[] = [];
  let next = waitingFor.keys().next().value;
  while (next !== undefined && !way.includes(next)) {
    way.push(next);
    next = byId.get(next)?.dependsOn.find((id) => waitingFor.has(id));
  }
  return next === undefined ? [] : way.slice(way.indexOf(next));
}
