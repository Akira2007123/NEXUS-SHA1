import type { AgentId } from "../core/primitives.ts";
import {
  AgentCapabilitySchema, type AgentCapabilities, type AgentCapability,
} from "./agent-capabilities.ts";
import { AgentDefinitionSchema, type AgentDefinition } from "./agent-definition.ts";

/** Agents and capabilities that do not fit together, such as two agents with the same ID. */
export class AgentRegistryError extends Error {
  override readonly name = "AgentRegistryError";
  readonly agentId: string;

  constructor(agentId: string, problem: string) {
    super(`Agent ${agentId}: ${problem}`);
    this.agentId = agentId;
  }
}

/**
 * The agents that work can be given to. All of them are registered when it is made, and nothing
 * can change it later, so every part of the runtime sees the same agents.
 */
export class AgentRegistry {
  readonly #agents = new Map<string, AgentDefinition>();
  readonly #capabilities = new Map<string, readonly AgentCapability[]>();

  /** Every agent needs capabilities, and capabilities need their agent. */
  constructor(agents: Iterable<AgentDefinition>, capabilities: AgentCapabilities) {
    for (const [id, names] of Object.entries(capabilities)) {
      const unknown = names.find((name) => !AgentCapabilitySchema.safeParse(name).success);
      if (unknown !== undefined) throw new AgentRegistryError(id, `unknown capability ${unknown}.`);
      this.#capabilities.set(id, [...names]);
    }
    for (const input of agents) {
      const agent = AgentDefinitionSchema.parse(input);
      if (this.#agents.has(agent.id)) {
        throw new AgentRegistryError(agent.id, "more than one agent has this ID.");
      }
      if (!this.#capabilities.get(agent.id)?.length) {
        throw new AgentRegistryError(agent.id, "it has no capabilities.");
      }
      this.#agents.set(agent.id, agent);
    }
    for (const id of this.#capabilities.keys()) {
      if (!this.#agents.has(id)) {
        throw new AgentRegistryError(id, "it has capabilities but no definition.");
      }
    }
  }

  /** All agents, in the order in which they were given. */
  list(): readonly AgentDefinition[] {
    return [...this.#agents.values()];
  }

  find(id: AgentId): AgentDefinition | undefined {
    return this.#agents.get(id);
  }

  /** Every agent that has this capability. There can be more than one, or none. */
  findByCapability(capability: AgentCapability): readonly AgentDefinition[] {
    return this.list().filter(({ id }) => this.#capabilities.get(id)?.includes(capability));
  }
}
