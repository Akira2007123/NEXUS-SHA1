import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { AgentDefinitionSchema } from "../../src/index.ts";
import { assertRefused, without } from "./support.ts";

const reviewer = {
  id: "code-reviewer",
  description: "Independent read-only review",
  model: "sonnet",
  tools: ["Read", "Grep", "Glob"],
  instructions: "You are NEXUS Independent Code Review.",
};

test("an agent definition with every field is accepted", () => {
  assert.deepEqual(AgentDefinitionSchema.parse(reviewer), reviewer);
});

test("a checked definition cannot be changed, and neither can its tools", () => {
  const definition = AgentDefinitionSchema.parse(reviewer);
  assert.ok(Object.isFrozen(definition));
  assert.ok(Object.isFrozen(definition.tools));
});

test("only the model may be left out", () => {
  assert.ok(AgentDefinitionSchema.safeParse(without(reviewer, "model")).success);
  for (const field of ["id", "description", "tools", "instructions"]) {
    assertRefused(AgentDefinitionSchema, without(reviewer, field), field);
  }
});

test("an agent definition with a malformed field is refused", () => {
  assertRefused(AgentDefinitionSchema, { ...reviewer, id: "Code Reviewer" }, "id");
  assertRefused(AgentDefinitionSchema, { ...reviewer, description: "" }, "description");
  assertRefused(AgentDefinitionSchema, { ...reviewer, instructions: " " }, "instructions");
  assertRefused(AgentDefinitionSchema, { ...reviewer, tools: "Read" }, "tools");
  assertRefused(AgentDefinitionSchema, { ...reviewer, tools: ["Read", ""] }, "tools.1");
  assertRefused(AgentDefinitionSchema, { ...reviewer, permissionMode: "bypassPermissions" }, "");
});

test("tools must be named one by one, so that no agent gets all of them by accident", () => {
  // In Claude Code, an agent file without `tools` gets every tool of the main session.
  assertRefused(AgentDefinitionSchema, without(reviewer, "tools"), "tools");
  assertRefused(AgentDefinitionSchema, { ...reviewer, tools: ["*"] }, "tools.0");
  assert.ok(AgentDefinitionSchema.safeParse({ ...reviewer, tools: [] }).success);
});

// global/agents/ is the source of the definitions. This reads the files without the parser in
// src/, so that a mistake in the parser cannot hide a file that does not fit the contract.
const folder = new URL("../../../global/agents/", import.meta.url);
const files = readdirSync(folder).filter((name) => name.endsWith(".md"));

test("there are agent files to compare with the contract", () => assert.ok(files.length > 0));

for (const file of files) {
  test(`global/agents/${file} fits the contract`, () => {
    const text = readFileSync(new URL(file, folder), "utf8").replaceAll("\r\n", "\n");
    const [, header = "", instructions = ""] = /^---\n(.*?)\n---\n(.*)$/s.exec(text) ?? [];
    // omitClaudeMd is known and left out: it is about how Claude Code starts the agent. Any
    // other setting, such as permissionMode, must first get a place in the contract.
    const known = ["name", "description", "model", "tools", "omitClaudeMd"];
    const settings = [...header.matchAll(/^([^\s:#-][^:]*):/gm)].map((match) => match[1]!);
    assert.deepEqual(settings.filter((name) => !known.includes(name)), []);
    const field = (name: string) => new RegExp(`^${name}: (.+)$`, "m").exec(header)?.[1];
    const definition = AgentDefinitionSchema.parse({
      id: field("name"),
      description: field("description"),
      model: field("model"),
      tools: [...header.matchAll(/^ {2}- (.+)$/gm)].map((match) => match[1]),
      instructions,
    });
    assert.equal(`${definition.id}.md`, file);
    assert.ok(definition.tools.length > 0);
  });
}
