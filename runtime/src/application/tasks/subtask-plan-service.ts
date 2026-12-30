// Saves the plan of a task. SubtaskPlanSchema checks what a plan shows by itself. This adds what
// also needs the task and the agents. How a plan is saved is up to the repository.
import type { AgentRegistry } from "../../agents/agent-registry.ts";
import type { TaskId } from "../../core/primitives.ts";
import { SubtaskPlanSchema, type SubtaskPlan } from "../../core/tasks/subtask-plan.ts";
import type {
  SubtaskRepository, TaskRepository,
} from "../../storage/interfaces/task-repository.ts";
import { TaskNotFoundError, TaskNotPlanningError } from "./task-service-errors.ts";

/** Everything that the service needs from outside. Nothing has a default. */
export interface SubtaskPlanServiceDependencies {
  readonly tasks: TaskRepository;
  readonly subtasks: SubtaskRepository;
  readonly agents: AgentRegistry;
}

export class SubtaskPlanService {
  readonly #dependencies: SubtaskPlanServiceDependencies;

  constructor(dependencies: SubtaskPlanServiceDependencies) {
    this.#dependencies = dependencies;
  }

  /**
   * Checks a new plan for this task, saves all of it or nothing, and gives back what was saved.
   * Does not change the task. Throws TaskNotFoundError, TaskNotPlanningError, or ZodError if the
   * plan is wrong. Errors of the repositories reach the caller unchanged.
   */
  async save(taskId: TaskId, plan: SubtaskPlan): Promise<SubtaskPlan> {
    const { tasks, subtasks, agents } = this.#dependencies;
    // Checked first, because no other plan can help a task that has ended.
    const task = await tasks.find(taskId);
    if (task === undefined) throw new TaskNotFoundError(taskId);
    if (task.status !== "planning") throw new TaskNotPlanningError(taskId, task.status);
    const checked = newPlanSchema(taskId, agents).parse(plan);
    await subtasks.addPlan(checked);
    return checked;
  }
}

/** What a new plan for this task must be. Its problems come in one ZodError. */
function newPlanSchema(taskId: TaskId, agents: AgentRegistry) {
  return SubtaskPlanSchema.superRefine((plan, ctx) => {
    plan.forEach((subtask, index) => {
      const report = (field: keyof typeof subtask, message: string) =>
        ctx.addIssue({ code: "custom", path: [index, field], message });
      // SubtaskPlanSchema already compares the others with the first one.
      if (index === 0 && subtask.taskId !== taskId) {
        report("taskId", `This plan is for ${subtask.taskId}, not for ${taskId}`);
      }
      if (subtask.status !== "pending") {
        report("status", `A new subtask must be pending, not ${subtask.status}`);
      }
      if (agents.find(subtask.agentId) === undefined) {
        report("agentId", `There is no agent ${subtask.agentId}`);
      }
    });
  });
}
