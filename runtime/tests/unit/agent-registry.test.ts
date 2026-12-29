import assert from "node:assert/strict";
import { test } from "node:test";
import { AgentRegistry, AgentRegistryError, type AgentDefinition } from "../../src/index.ts";
import { agentId } from "./support.ts";

const agent = (id: string): AgentDefinition => ({
  id: agentId(id),
  description: `Does the work of ${id}`,
  tools: ["Read"],
  instructions: "Work.",
});
const [a, b] = [agent("agent-a"), agent("agent-b")];
const registry = new AgentRegistry([b, a], {
  "agent-a": ["review_code", "review_security"],
  "agent-b": ["review_code"],
});

test("agents are listed in the order in which they were given", () => {
  assert.deepEqual(registry.list(), [b, a]);
});

test("an agent is found by its ID, and an unknown ID gives undefined", () => {
  assert.deepEqual(registry.find(agentId("agent-a")), a);
  assert.equal(registry.find(agentId("agent-c")), undefined);
  assert.equal(registry.find(agentId("constructor")), undefined);
});

test("a search by capability gives every agent that has it", () => {
  assert.deepEqual(registry.findByCapability("review_code"), [b, a]);
  assert.deepEqual(registry.findByCapability("review_security"), [a]);
  assert.deepEqual(registry.findByCapability("write_tests"), []);
});

test("nothing outside can change what is registered", () => {
  const tools = ["Read"];
  const capabilities: ["review_code" | "write_tests"] = ["review_code"];
  const own = new AgentRegistry([{ ...a, tools }], { "agent-a": capabilities });
  tools.push("Bash");
  capabilities[0] = "write_tests";
  (own.list() as AgentDefinition[]).pop();
  assert.deepEqual(own.list(), [a]);
  assert.deepEqual(own.findByCapability("review_code"), [a]);
  assert.deepEqual(own.findByCapability("write_tests"), []);
  assert.ok(Object.isFrozen(own.find(a.id)));
  assert.ok(Object.isFrozen(own.find(a.id)?.tools));
});

test("a definition that does not fit the contract is refused", () => {
  const capabilities = { "agent-a": ["review_code"] } as const;
  assert.throws(() => new AgentRegistry([{ ...a, tools: ["*"] }], capabilities), /tools/);
});

/** Checks that these agents and capabilities are refused because of the agent `id`. */
function refuses(ids: string[], capabilities: object, id: string, message: RegExp): void {
  assert.throws(() => new AgentRegistry(ids.map(agent), { ...capabilities }), (error) => {
    assert.ok(error instanceof AgentRegistryError);
    assert.equal(error.name, "AgentRegistryError");
    assert.equal(error.agentId, id);
    assert.ok(error.message.includes(id));
    assert.match(error.message, message);
    return true;
  });
}

test("two agents with the same ID are refused", () => {
  refuses(["agent-a", "agent-a"], { "agent-a": ["review_code"] }, "agent-a", /more than one/);
});

test("an agent without capabilities is refused", () => {
  refuses(["agent-a"], {}, "agent-a", /no capabilities/);
  refuses(["agent-a"], { "agent-a": [] }, "agent-a", /no capabilities/);
  refuses(["constructor"], {}, "constructor", /no capabilities/);
});

test("a capability that does not exist is refused", () => {
  refuses(["agent-a"], { "agent-a": ["review_code", "fly"] }, "agent-a", /unknown capability fly/);
});

test("capabilities of an agent that is missing are refused", () => {
  const capabilities = { "agent-a": ["review_code"], "agent-b": ["review_code"] };
  refuses(["agent-a"], capabilities, "agent-b", /no definition/);
});
