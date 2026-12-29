import assert from "node:assert/strict";
import { test } from "node:test";
import { ConflictError } from "../../src/index.ts";
import { taskId } from "./support.ts";

test("a conflict can be told apart from other storage errors and names what changed", () => {
  const error = new ConflictError(taskId());
  assert.ok(error instanceof Error);
  assert.equal(error.name, "ConflictError");
  assert.equal(error.entityId, taskId());
  assert.match(error.message, /task_\S+ was changed/);
});
