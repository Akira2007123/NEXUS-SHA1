import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AgentIdSchema,
  EventIdSchema,
  SubtaskIdSchema,
  TaskIdSchema,
  TaskRequestIdSchema,
  TimestampSchema,
} from "../../src/index.ts";
import { assertRefused } from "./support.ts";

const UUID = "3f2b8c1e-9d4a-4c6b-8e7f-0a1b2c3d4e5f";

test("an ID is its kind followed by a UUID", () => {
  assert.equal(TaskRequestIdSchema.parse(`request_${UUID}`), `request_${UUID}`);
  assert.equal(TaskIdSchema.parse(`task_${UUID}`), `task_${UUID}`);
  assert.equal(SubtaskIdSchema.parse(`subtask_${UUID}`), `subtask_${UUID}`);
});

test("an ID of another kind is refused", () => {
  assertRefused(TaskIdSchema, `subtask_${UUID}`, "");
  assertRefused(SubtaskIdSchema, `task_${UUID}`, "");
  assertRefused(TaskRequestIdSchema, `task_${UUID}`, "");
});

test("an event has an ID of its own kind", () => {
  assert.equal(EventIdSchema.parse(`event_${UUID}`), `event_${UUID}`);
  for (const id of [`task_${UUID}`, UUID, "event_1", `event_${UUID}\n`]) {
    assertRefused(EventIdSchema, id, "");
  }
  assertRefused(TaskIdSchema, `event_${UUID}`, "");
});

test("an ID that could leave a folder when used as a file name is refused", () => {
  for (const id of ["", UUID, `task${UUID}`, "task_", "task_1", `task_../${UUID}`,
    `task_${UUID}/..`, `task_${UUID}\n`, `task_${UUID.toUpperCase()}`]) {
    assertRefused(TaskIdSchema, id, "");
  }
});

test("an agent ID is a lowercase name with single dashes", () => {
  for (const id of ["repo-explorer", "sentinel", "qa2"]) assert.equal(AgentIdSchema.parse(id), id);
  for (const id of ["", "Repo-Explorer", "code reviewer", "-a", "a-", "a--b", "../a", "a.md"]) {
    assertRefused(AgentIdSchema, id, "");
  }
});

test("a timestamp is exactly what Date.toISOString() gives", () => {
  const value = new Date(Date.UTC(2026, 11, 28, 19, 5, 52, 7)).toISOString();
  assert.equal(TimestampSchema.parse(value), value);
});

test("a timestamp in another form, or that does not exist, is refused", () => {
  for (const value of ["", "yesterday", "2026-12-28", "2026-12-28T19:05:52Z",
    "2026-12-28T19:05:52.000", "2026-12-29T02:05:52.000+07:00", "2026-02-30T00:00:00.000Z",
    "2026-12-28T24:00:00.000Z", 1798484752000, new Date(0)]) {
    assertRefused(TimestampSchema, value, "");
  }
});
