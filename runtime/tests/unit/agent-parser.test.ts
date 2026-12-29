import assert from "node:assert/strict";
import { test } from "node:test";
// Not in index.ts: other code gets agents from the registry, not from the text of a file.
import { parseAgentFile } from "../../src/agents/agent-parser.ts";
import { AgentFileError } from "../../src/index.ts";

const TEXT = `---
name: code-reviewer
description: Read-only review, for "correctness" (not style); see C#.
model: sonnet
omitClaudeMd: true
tools:
  - Read
  - mcp__my-server__get_diff
---

You review.

---
More.
`;
const reviewer = {
  id: "code-reviewer",
  description: 'Read-only review, for "correctness" (not style); see C#.',
  model: "sonnet",
  tools: ["Read", "mcp__my-server__get_diff"],
  instructions: "You review.\n\n---\nMore.",
};

test("a file becomes an agent definition, with the line ends of Linux and of Windows", () => {
  assert.deepEqual(parseAgentFile("a.md", TEXT), reviewer);
  assert.deepEqual(parseAgentFile("a.md", TEXT.replaceAll("\n", "\r\n")), reviewer);
});

test("settings may be in any order, and model and omitClaudeMd may be left out", () => {
  const { model: _, ...withoutModel } = reviewer;
  const text = `---
tools:
  - Read
  - mcp__my-server__get_diff
description: ${reviewer.description}
name: code-reviewer
---
${reviewer.instructions}`;
  assert.deepEqual(parseAgentFile("a.md", text), withoutModel);
});

test("a description may have letters of other languages", () => {
  const description = "Überprüft Code – sorgfältig, 审查代码";
  const text = TEXT.replace(reviewer.description, description);
  assert.equal(parseAgentFile("a.md", text).description, description);
});

test("a file that asks for the model of the main session has no model of its own", () => {
  for (const model of ["inherit", "Inherit"]) {
    assert.ok(!("model" in parseAgentFile("a.md", TEXT.replace("sonnet", model))));
  }
});

// Each row changes one thing in TEXT. Claude Code reads these files as YAML, so everything that
// YAML could read in another way than it looks must be refused.
const refused: [what: string, from: string, to: string, message: RegExp][] = [
  ["no header", "---\nname", "name", /first line must be exactly ---/],
  ["a byte order mark", "---\nname", "\uFEFF---\nname", /first line must be exactly ---/],
  ["a header without an end", TEXT.slice(TEXT.indexOf("\n---\n")), "", /no second line of ---/],
  ["text that is not UTF-8", "You review", "You r\uFFFDview", /not UTF-8/],
  ["no name", "name: code-reviewer\n", "", /no name/],
  ["a name that is not an ID", "code-reviewer", "Code Reviewer", /name: /],
  ["a name that is nothing in YAML", "code-reviewer", "null", /Line 2: name/],
  ["no description", `description: ${reviewer.description}\n`, "", /no description/],
  ["the end of a header in the description", "Read-only", "Read --- only", /Line 3: description/],
  ["no instructions", TEXT.slice(TEXT.indexOf("\nYou")), "", /instructions: /],
  ["no tools", "tools:\n  - Read\n  - mcp__my-server__get_diff\n", "", /no tools/],
  ["an empty list of tools", "  - Read\n  - mcp__my-server__get_diff\n", "", /no tools/],
  ["all tools at once", "- Read", "- *", /Line 7: /],
  ["every tool of an MCP server", "- Read", "- mcp__my-server", /Line 7: .*each tool/],
  ["an MCP server without a tool", "- Read", "- mcp__my-server__", /Line 7: .*each tool/],
  ["a rule in the place of a tool", "- Read", "- Bash(git *)", /Line 7: /],
  ["two tools on one line", "- Read", "- Read, Write", /Line 7: /],
  ["a tool that is nothing in YAML", "- Read", "- null", /Line 7: /],
  ["the end of a header in a tool", "- Read", "- Read---", /Line 7: /],
  ["a tool with another indentation", "  - Read", "    - Read", /Line 7: /],
  ["a tool without indentation", "  - Read", "- Read", /Line 7: /],
  ["tools on one line", "tools:", "tools: Read, Grep", /Line 6: .*own line/],
  ["a list below another setting", "model: sonnet", "model: sonnet\n  - Write", /Line 5: /],
  ["an unknown setting", "model: sonnet", "permissionMode: plan", /Line 4: .*permissionMode/],
  ["a setting in capitals", "model: sonnet", "Model: sonnet", /Line 4: .*Model/],
  ["a setting twice", "model: sonnet", "model: sonnet\nmodel: opus", /Line 5: model .*twice/],
  ["tools twice", "\n---\n\nYou", "\ntools:\n  - Bash\n---\n\nYou", /Line 9: tools .*twice/],
  ["a setting without a value", "model: sonnet", "model:", /Line 4: /],
  ["a setting without a space", "model: sonnet", "model:sonnet", /Line 4: /],
  ["omitClaudeMd that is not true or false", "Md: true", "Md: maybe", /Line 5: omitClaudeMd/],
  ["quotes", "model: sonnet", 'model: "sonnet"', /Line 4: model/],
  ["a word that is nothing in YAML", "model: sonnet", "model: Null", /Line 4: model/],
  ["a word that is true in YAML", "model: sonnet", "model: yes", /Line 4: model/],
  ["a word that is false in YAML", "model: sonnet", "model: off", /Line 4: model/],
  ["a comment after a value", "model: sonnet", "model: sonnet # fast", /Line 4: model/],
  ["a setting inside a value", "model: sonnet", "model: sonnet: fast", /Line 4: model/],
  ["a colon at the end", "model: sonnet", "model: sonnet:", /Line 4: model/],
  ["a space at the end", "model: sonnet", "model: sonnet ", /Line 4: model/],
  ["the end of a header in a value", "model: sonnet", "model: a --- b", /Line 4: model/],
  ["a tab", "model: sonnet", "model: son\tnet", /Line 4: model/],
  ["a character that nobody can see", "model: sonnet", "model: son\u200Bnet", /Line 4: model/],
  ["a line break of YAML", "model: sonnet", "model: son\u2028net", /Line 4: /],
  ["\\n, which Claude Code turns into a line break", "Read-only", "Read\\nonly", /Line 3: /],
  ["a comment line", "model: sonnet", "# model: sonnet", /Line 4: /],
  ["text over more lines", "model: sonnet", "model: >\n  sonnet", /Line 4: model/],
  ["a second line of text", "model: sonnet", "model: sonnet\n  fast", /Line 5: /],
  ["an empty line in the header", "model: sonnet", "\nmodel: sonnet", /Line 4: /],
];
for (const [what, from, to, message] of refused) {
  test(`refused: ${what}`, () => {
    assert.ok(TEXT.includes(from));
    assert.throws(() => parseAgentFile("a.md", TEXT.replace(from, to)), (error) => {
      assert.ok(error instanceof AgentFileError);
      assert.equal(error.name, "AgentFileError");
      assert.equal(error.file, "a.md");
      assert.match(error.message, /^a\.md: /);
      assert.match(error.message, message);
      return true;
    });
  });
}
