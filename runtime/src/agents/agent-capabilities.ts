// What each agent is for. The files in global/agents/ say it only in sentences, and the tools do
// not show it either: four agents have the same ones.
import { z } from "zod";

/**
 * A kind of work that an agent can be chosen for. It gives no permission: what an agent may use
 * is only in its `tools`.
 */
export const AgentCapabilitySchema = z.enum([
  "explore_repository",
  "plan_architecture",
  "implement_change",
  "write_tests",
  "run_checks",
  "review_code",
  "review_security",
]);
export type AgentCapability = z.infer<typeof AgentCapabilitySchema>;

/** The capabilities of each agent, by its ID. */
export type AgentCapabilities = Readonly<Record<string, readonly AgentCapability[]>>;

export const AGENT_CAPABILITIES: AgentCapabilities = {
  "repo-explorer": ["explore_repository"],
  "architecture-planner": ["plan_architecture"],
  // Writing tests is here and not at test-engineer, whose instructions forbid it to change source.
  "software-developer": ["implement_change", "write_tests"],
  "test-engineer": ["run_checks"],
  "code-reviewer": ["review_code"],
  "security-auditor": ["review_security"],
};
