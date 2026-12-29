// Loads the real files in global/agents/, and broken copies of them in a temporary folder.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { AgentCapabilitySchema, AgentIdSchema, loadAgentRegistry } from "../../src/index.ts";

const source = join(import.meta.dirname, "../../../global/agents");

test("the six agents are loaded", async () => {
  const registry = await loadAgentRegistry();
  // Written out, so that a change of the tools of an agent needs a change here too.
  assert.deepEqual(registry.list().map(({ id, model, tools }) => [id, model, tools.join(" ")]), [
    ["architecture-planner", "sonnet", "Read Grep Glob"],
    ["code-reviewer", "sonnet", "Read Grep Glob"],
    ["repo-explorer", "haiku", "Read Grep Glob"],
    ["security-auditor", "sonnet", "Read Grep Glob"],
    ["software-developer", "sonnet", "Read Grep Glob Edit Write Bash PowerShell"],
    ["test-engineer", "sonnet", "Read Grep Glob Bash PowerShell"],
  ]);
});

test("the agents are found from every current folder", () => {
  const index = JSON.stringify(new URL("../../src/index.ts", import.meta.url));
  const code = `import { loadAgentRegistry } from ${index};
    console.log((await loadAgentRegistry()).list().length);`;
  const args = ["--input-type=module", "--eval", code];
  assert.equal(execFileSync(process.execPath, args, { cwd: tmpdir(), encoding: "utf8" }), "6\n");
});

test("each agent has the description and the instructions of its file", async () => {
  const registry = await loadAgentRegistry();
  for (const name of fs.readdirSync(source).filter((name) => name.endsWith(".md"))) {
    const text = fs.readFileSync(join(source, name), "utf8").replaceAll("\r\n", "\n");
    const agent = registry.find(AgentIdSchema.parse(name.replace(".md", "")));
    assert.ok(agent, name);
    assert.ok(text.includes(`\ndescription: ${agent.description}\n`), name);
    assert.ok(text.endsWith(`\n---\n\n${agent.instructions}\n`), name);
  }
});

test("every capability leads to the right agent", async () => {
  const registry = await loadAgentRegistry();
  const found = AgentCapabilitySchema.options.map((capability) =>
    [capability, registry.findByCapability(capability).map(({ id }) => id)]);
  assert.deepEqual(Object.fromEntries(found), {
    explore_repository: ["repo-explorer"],
    plan_architecture: ["architecture-planner"],
    implement_change: ["software-developer"],
    write_tests: ["software-developer"],
    run_checks: ["test-engineer"],
    review_code: ["code-reviewer"],
    review_security: ["security-auditor"],
  });
});

/** A copy of global/agents/ that a test may break. */
function copyAgents(t: TestContext): string {
  const folder = fs.mkdtempSync(join(tmpdir(), "nexus-agents-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  fs.cpSync(source, folder, { recursive: true });
  return folder;
}

/** Checks that nothing is loaded, and that the error names the file. */
const refusesFile = (folder: string, name: string, message: RegExp) =>
  assert.rejects(loadAgentRegistry(folder), {
    name: "AgentFileError",
    file: join(folder, name),
    message,
  });

test("files that are not .md are left alone", async (t) => {
  const folder = copyAgents(t);
  fs.writeFileSync(join(folder, ".DS_Store"), "no agent");
  assert.equal((await loadAgentRegistry(folder)).list().length, 6);
});

test("one bad file stops everything", async (t) => {
  const folder = copyAgents(t);
  fs.writeFileSync(join(folder, "README.md"), "# Agents\n");
  await refusesFile(folder, "README.md", /first line/);
});

test("a file that is not saved as UTF-8 is refused", async (t) => {
  const folder = copyAgents(t);
  fs.appendFileSync(join(folder, "code-reviewer.md"), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
  await refusesFile(folder, "code-reviewer.md", /not UTF-8/);
});

test("a file must have the ID as its name", async (t) => {
  const folder = copyAgents(t);
  fs.copyFileSync(join(folder, "code-reviewer.md"), join(folder, "code-reviewer-2.md"));
  await refusesFile(folder, "code-reviewer-2.md", /must be named code-reviewer\.md/);
});

test("a file that ends in .MD is refused and not skipped", async (t) => {
  const folder = copyAgents(t);
  fs.rmSync(join(folder, "code-reviewer.md"));
  fs.copyFileSync(join(source, "code-reviewer.md"), join(folder, "code-reviewer.MD"));
  await refusesFile(folder, "code-reviewer.MD", /must be named code-reviewer\.md/);
});

test("a folder is refused, because Claude Code would also find the agents in it", async (t) => {
  const folder = copyAgents(t);
  fs.mkdirSync(join(folder, "old"));
  await refusesFile(folder, "old", /no folders or links/);
});

test("a link is refused, because install.sh would not copy it", async (t) => {
  const folder = copyAgents(t);
  const name = "code-reviewer.md";
  fs.rmSync(join(folder, name));
  try {
    fs.symlinkSync(join(source, name), join(folder, name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
    return t.skip("This account may not make links");
  }
  await refusesFile(folder, name, /no folders or links/);
});

test("a missing agent and an agent without capabilities are refused", async (t) => {
  const folder = copyAgents(t);
  const text = fs.readFileSync(join(folder, "code-reviewer.md"), "utf8");
  fs.rmSync(join(folder, "code-reviewer.md"));
  const error = { name: "AgentRegistryError" };
  const missing = { ...error, agentId: "code-reviewer", message: /no definition/ };
  await assert.rejects(loadAgentRegistry(folder), missing);

  fs.writeFileSync(join(folder, "code-reviewer.md"), text);
  fs.writeFileSync(join(folder, "helper.md"), text.replace("name: code-reviewer", "name: helper"));
  const unknown = { ...error, agentId: "helper", message: /no capabilities/ };
  await assert.rejects(loadAgentRegistry(folder), unknown);
});

test("a folder that does not exist gives the error of Node.js, with the path", async (t) => {
  const folder = join(copyAgents(t), "none");
  await assert.rejects(loadAgentRegistry(folder), { code: "ENOENT", path: folder });
});
