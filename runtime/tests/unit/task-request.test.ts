import assert from "node:assert/strict";
import { test } from "node:test";
import { ExecutionModeSchema, TaskRequestSchema } from "../../src/index.ts";
import { assertRefused, at, requestId, without } from "./support.ts";

const minimal = { id: requestId(), objective: "Fix the export button", requestedAt: at(0) };

test("the execution modes are sequential, parallel and hybrid", () => {
  assert.deepEqual(ExecutionModeSchema.options, ["sequential", "parallel", "hybrid"]);
  for (const mode of ExecutionModeSchema.options) {
    assert.equal(ExecutionModeSchema.parse(mode), mode);
  }
});

test("an unknown execution mode is refused", () => {
  for (const mode of ["", "Sequential", "serial", null, undefined, 0]) {
    assertRefused(ExecutionModeSchema, mode, "");
  }
});

test("a request needs only an ID, an objective and a time", () => {
  assert.deepEqual(TaskRequestSchema.parse(minimal), minimal);
});

test("a request can carry acceptance criteria, constraints and an execution mode", () => {
  const full = {
    ...minimal,
    acceptanceCriteria: ["The file downloads in Safari"],
    constraints: ["Do not change the API"],
    executionMode: "hybrid",
  };
  assert.deepEqual(TaskRequestSchema.parse(full), full);
});

test("spaces around a text are removed", () => {
  assert.equal(TaskRequestSchema.parse({ ...minimal, objective: "  Fix it\n" }).objective, "Fix it");
});

test("an optional field is left out and not undefined, so saving changes nothing", () => {
  for (const field of ["acceptanceCriteria", "constraints", "executionMode"]) {
    assertRefused(TaskRequestSchema, { ...minimal, [field]: undefined }, field);
  }
});

test("a request without a required field is refused", () => {
  for (const field of Object.keys(minimal)) {
    assertRefused(TaskRequestSchema, without(minimal, field), field);
  }
});

test("a request with a malformed field is refused", () => {
  assertRefused(TaskRequestSchema, { ...minimal, id: "1" }, "id");
  assertRefused(TaskRequestSchema, { ...minimal, objective: " \n\t" }, "objective");
  assertRefused(TaskRequestSchema, { ...minimal, objective: 7 }, "objective");
  assertRefused(TaskRequestSchema, { ...minimal, requestedAt: "today" }, "requestedAt");
  assertRefused(TaskRequestSchema, { ...minimal, executionMode: "fast" }, "executionMode");
  assertRefused(TaskRequestSchema, { ...minimal, acceptanceCriteria: "one" }, "acceptanceCriteria");
  assertRefused(TaskRequestSchema, { ...minimal, constraints: ["ok", ""] }, "constraints.1");
});

test("a request with an unknown field is refused, so a typing error is not ignored", () => {
  assertRefused(TaskRequestSchema, { ...minimal, executionmode: "hybrid" }, "");
});

test("something that is not an object is refused", () => {
  for (const value of [null, undefined, "Fix it", 1, []]) {
    assertRefused(TaskRequestSchema, value, "");
  }
});

test("a checked request cannot be changed, and the input stays as it was", () => {
  const input = { ...minimal, constraints: ["one"] };
  const request = TaskRequestSchema.parse(input);
  assert.throws(() => Object.assign(request, { objective: "other" }), TypeError);
  assert.throws(() => (request.constraints as string[]).push("two"), TypeError);
  input.constraints.push("two");
  assert.deepEqual(request.constraints, ["one"]);
});
