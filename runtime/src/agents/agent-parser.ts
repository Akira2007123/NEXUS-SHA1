// Reads the text of one agent file. Claude Code reads the same files as YAML. If the runtime read
// something in another way, it could show fewer tools than the agent really gets. So only the
// simple form that the files have is accepted, and the rest is refused.
import { AgentDefinitionSchema, type AgentDefinition } from "./agent-definition.ts";

/** An agent file that the runtime cannot use, and why. */
export class AgentFileError extends Error {
  override readonly name = "AgentFileError";
  readonly file: string;

  constructor(file: string, problem: string) {
    super(`${file}: ${problem}`);
    this.file = file;
  }
}

/**
 * Every setting that a file may have. Another one, such as permissionMode, can change what the
 * agent may do, so it first needs a place in AgentDefinition.
 */
const SETTINGS = ["name", "description", "model", "tools", "omitClaudeMd"];

/** Words that YAML reads as nothing, true or false, and not as text. */
const YAML_WORD = /^(null|true|false|yes|no|on|off)$/i;

/** Whether Claude Code reads this as the same text: no quotes, list, hidden character, … */
function isPlainText(value: string): boolean {
  return /^\p{L}/u.test(value)
    && !YAML_WORD.test(value)
    && !/\p{C}|: | #|[:\s]$/u.test(value)
    // Not from YAML: Claude Code can end the settings at ---, and makes a line break of \n.
    && !/---|\\n/.test(value);
}

/** `file` is only for the messages of the errors. */
export function parseAgentFile(file: string, text: string): AgentDefinition {
  const refuse = (problem: string) => new AgentFileError(file, problem);

  // Node.js puts this character in the place of bytes that are not UTF-8.
  if (text.includes("\uFFFD")) throw refuse("The file is not UTF-8. It has the character U+FFFD.");
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  if (lines[0] !== "---") {
    throw refuse("The first line must be exactly ---, with no space or byte order mark.");
  }
  const end = lines.indexOf("---", 1);
  if (end === -1) throw refuse("There is no second line of ---.");

  const settings = new Map<string, string>();
  const tools: string[] = [];
  let current = "";
  for (const [index, line] of lines.slice(1, end).entries()) {
    const refuseLine = (problem: string) => refuse(`Line ${index + 2}: ${problem}`);

    const tool = /^ {2}- ([\w-]+)$/.exec(line)?.[1];
    if (tool !== undefined && current === "tools" && isPlainText(tool)) {
      if (/^mcp__(?!.+__.)/.test(tool)) {
        throw refuseLine(`${tool} is a whole server. Name each tool: mcp__server__tool.`);
      }
      tools.push(tool);
      continue;
    }

    const [, name, value = ""] = /^([A-Za-z]+):(?: (.+))?$/.exec(line) ?? [];
    if (name === undefined) {
      throw refuseLine('Expected "setting: value", or "  - Tool" below tools.');
    }
    if (!SETTINGS.includes(name)) throw refuseLine(`${name} is not a setting that is allowed.`);
    if (settings.has(name)) throw refuseLine(`${name} is there twice.`);
    if (name === "tools") {
      if (value !== "") throw refuseLine('Each tool needs its own line, as "  - Tool".');
    } else if (name === "omitClaudeMd") {
      if (!["true", "false"].includes(value)) throw refuseLine(`${name} must be true or false.`);
    } else if (!isPlainText(value)) {
      throw refuseLine(`${name} must be plain text that starts with a letter. See README.md.`);
    }
    settings.set(name, value);
    current = name;
  }

  for (const name of ["name", "description"]) {
    if (!settings.has(name)) throw refuse(`The file has no ${name}.`);
  }
  // Without tools, Claude Code gives an agent every tool.
  if (tools.length === 0) throw refuse("The file has no tools.");

  // "inherit" means the same as no model: the one of the main session.
  const model = settings.get("model")?.replace(/^inherit$/i, "");
  // omitClaudeMd is left out: it is only about how Claude Code starts the agent.
  const result = AgentDefinitionSchema.safeParse({
    id: settings.get("name"),
    description: settings.get("description"),
    ...(model && { model }),
    tools,
    instructions: lines.slice(end + 1).join("\n"),
  });
  if (result.success) return result.data;
  const problems = result.error.issues.map(({ path: [field], message }) =>
    `${field === "id" ? "name" : String(field)}: ${message}`);
  throw refuse(problems.join("; "));
}
