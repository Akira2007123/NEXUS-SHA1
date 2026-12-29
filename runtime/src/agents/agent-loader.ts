// The only file of the runtime that uses the file system. It reads and never writes.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { AGENT_CAPABILITIES } from "./agent-capabilities.ts";
import type { AgentDefinition } from "./agent-definition.ts";
import { AgentFileError, parseAgentFile } from "./agent-parser.ts";
import { AgentRegistry } from "./agent-registry.ts";

/** Found from this file, because the current folder can be the project of somebody else. */
const AGENTS_FOLDER = join(import.meta.dirname, "../../../global/agents");

/** Reads every agent file. If one of them is wrong, it throws, and no agent is loaded. */
export async function loadAgentRegistry(folder = AGENTS_FOLDER): Promise<AgentRegistry> {
  const entries = await readdir(folder, { withFileTypes: true });
  const agents: AgentDefinition[] = [];
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const file = join(folder, entry.name);
    // Claude Code also finds agents in folders, and install.sh does not copy links.
    if (!entry.isFile()) throw new AgentFileError(file, "There may be no folders or links here.");
    if (!entry.name.toLowerCase().endsWith(".md")) continue;
    const agent = parseAgentFile(file, await readFile(file, "utf8"));
    if (entry.name !== `${agent.id}.md`) {
      throw new AgentFileError(file, `The file must be named ${agent.id}.md, like its agent.`);
    }
    agents.push(agent);
  }
  return new AgentRegistry(agents, AGENT_CAPABILITIES);
}
