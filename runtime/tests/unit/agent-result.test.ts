import assert from "node:assert/strict";
import { test } from "node:test";
import { AgentResultSchema } from "../../src/index.ts";
import {
  agentId, assertRefused, at, cancellation, failure, subtaskId, taskId, without,
} from "./support.ts";

const base = {
  taskId: taskId(),
  subtaskId: subtaskId(),
  agentId: agentId(),
  attempt: 1,
  output: "Changed src/export.ts. 12 tests passed.",
  startedAt: at(1),
  finishedAt: at(2),
};
const VALID = {
  succeeded: { ...base, outcome: "succeeded" },
  failed: { ...base, outcome: "failed", failure },
  cancelled: { ...base, outcome: "cancelled", cancellation },
};

for (const [outcome, result] of Object.entries(VALID)) {
  test(`a result of an attempt that ${outcome} is accepted`, () => {
    assert.deepEqual(AgentResultSchema.parse(result), result);
  });
}

test("a checked result cannot be changed, and neither can its failure or cancellation", () => {
  const failed = AgentResultSchema.parse(VALID.failed);
  const cancelled = AgentResultSchema.parse(VALID.cancelled);
  for (const value of [failed, failed.failure, cancelled.cancellation]) {
    assert.ok(Object.isFrozen(value));
  }
});

test("a result without a required field is refused", () => {
  for (const field of Object.keys(VALID.succeeded)) {
    assertRefused(AgentResultSchema, without(VALID.succeeded, field), field);
  }
});

test("a result with a malformed field is refused", () => {
  const result = VALID.succeeded;
  assertRefused(AgentResultSchema, { ...result, outcome: "running" }, "outcome");
  assertRefused(AgentResultSchema, { ...result, attempt: 0 }, "attempt");
  assertRefused(AgentResultSchema, { ...result, subtaskId: taskId() }, "subtaskId");
  assertRefused(AgentResultSchema, { ...result, output: { text: "x" } }, "output");
  assertRefused(AgentResultSchema, { ...result, status: "succeeded" }, "");
});

test("an agent that said nothing gives an empty output, not a missing one", () => {
  assert.ok(AgentResultSchema.safeParse({ ...VALID.failed, output: "" }).success);
});

test("only a failed attempt has a failure, and only a cancelled one a cancellation", () => {
  assertRefused(AgentResultSchema, without(VALID.failed, "failure"), "failure");
  assertRefused(AgentResultSchema, without(VALID.cancelled, "cancellation"), "cancellation");
  assertRefused(AgentResultSchema, { ...VALID.succeeded, failure }, "failure");
  assertRefused(AgentResultSchema, { ...VALID.failed, cancellation }, "cancellation");
});

test("an attempt cannot finish before it started", () => {
  assertRefused(AgentResultSchema, { ...VALID.succeeded, finishedAt: at(0) }, "finishedAt");
});
