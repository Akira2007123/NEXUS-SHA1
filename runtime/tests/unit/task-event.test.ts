import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import {
  EventIdSchema, FailureSchema, SubtaskIdSchema, TaskEventSchema, TaskIdSchema,
  TaskRequestIdSchema, TaskSchema, TaskStatusSchema, TimestampSchema,
} from "../../src/index.ts";
import { assertRefused, at, requestId, subtaskId, taskId, without } from "./support.ts";

const common = {
  id: "event_00000000-0000-4000-8000-000000000001",
  version: 1,
  taskId: taskId(),
  occurredAt: at(5),
};
const created = { ...common, type: "task.created", payload: { requestId: requestId() } };
const taskChanged = {
  ...common,
  type: "task.status_changed",
  payload: { from: "created", to: "validating" },
};
const planSaved = {
  ...common,
  type: "subtask.plan_saved",
  payload: { subtaskIds: [subtaskId(1), subtaskId(2)] },
};
const subtaskChanged = {
  ...common,
  type: "subtask.status_changed",
  subtaskId: subtaskId(),
  payload: { from: "ready", to: "running", attempts: 1 },
};
const EVENTS = [created, taskChanged, planSaved, subtaskChanged];

test("each of the four kinds is accepted as it is, and is the same after JSON", () => {
  for (const event of EVENTS) {
    const parsed = TaskEventSchema.parse(event);
    assert.deepEqual(parsed, event);
    assert.deepEqual(TaskEventSchema.parse(JSON.parse(JSON.stringify(parsed))), parsed);
  }
});

test("an event cannot be changed", () => {
  for (const event of EVENTS) {
    const parsed = TaskEventSchema.parse(event);
    assert.ok(Object.isFrozen(parsed), event.type);
    assert.ok(Object.isFrozen(parsed.payload), event.type);
  }
  const plan = TaskEventSchema.parse(planSaved);
  assert.ok(plan.type === "subtask.plan_saved" && Object.isFrozen(plan.payload.subtaskIds));
});

test("every field is needed, and no other field is accepted", () => {
  for (const event of EVENTS) {
    for (const field of Object.keys(event)) {
      assertRefused(TaskEventSchema, without(event, field), field);
    }
    for (const field of Object.keys(event.payload)) {
      const payload = without(event.payload, field);
      assertRefused(TaskEventSchema, { ...event, payload }, `payload.${field}`);
    }
    assertRefused(TaskEventSchema, { ...event, message: "x" }, "");
    const payload = { ...event.payload, message: "x" };
    assertRefused(TaskEventSchema, { ...event, payload }, "payload");
  }
});

test("another version or kind of event is refused", () => {
  for (const event of EVENTS) {
    for (const version of [0, 2, "1"]) {
      assertRefused(TaskEventSchema, { ...event, version }, "version");
    }
    for (const type of ["approval.required", "task", ""]) {
      assertRefused(TaskEventSchema, { ...event, type }, "type");
    }
  }
});

test("only a change of a subtask names a subtask", () => {
  for (const event of [created, taskChanged, planSaved]) {
    assertRefused(TaskEventSchema, { ...event, subtaskId: subtaskId() }, "");
  }
});

test("each ID must be of its own kind, and the time must be a timestamp", () => {
  for (const event of EVENTS) {
    assertRefused(TaskEventSchema, { ...event, id: taskId() }, "id");
    assertRefused(TaskEventSchema, { ...event, taskId: subtaskId() }, "taskId");
    assertRefused(TaskEventSchema, { ...event, occurredAt: "today" }, "occurredAt");
  }
  assertRefused(TaskEventSchema, { ...subtaskChanged, subtaskId: taskId() }, "subtaskId");
  assertRefused(TaskEventSchema, { ...created, payload: { requestId: taskId() } },
    "payload.requestId");
  assertRefused(TaskEventSchema, { ...planSaved, payload: { subtaskIds: [subtaskId(), taskId()] } },
    "payload.subtaskIds.1");
});

test("a task and a subtask each have only their own statuses", () => {
  for (const field of ["from", "to"]) {
    const ready = { ...taskChanged.payload, [field]: "ready" };
    assertRefused(TaskEventSchema, { ...taskChanged, payload: ready }, `payload.${field}`);
    const queued = { ...subtaskChanged.payload, [field]: "queued" };
    assertRefused(TaskEventSchema, { ...subtaskChanged, payload: queued }, `payload.${field}`);
  }
});

test("a change of status must change it", () => {
  for (const event of [taskChanged, subtaskChanged]) {
    const payload = { ...event.payload, to: event.payload.from };
    assertRefused(TaskEventSchema, { ...event, payload }, "payload.to");
  }
});

test("an old event stays readable: the schema does not look at the tables of the lifecycle", () => {
  const payload = { from: "succeeded", to: "created" };
  assert.deepEqual(TaskEventSchema.parse({ ...taskChanged, payload }).payload, payload);
});

test("a saved plan has subtasks, and attempts is a whole number that is not negative", () => {
  assertRefused(TaskEventSchema, { ...planSaved, payload: { subtaskIds: [] } },
    "payload.subtaskIds");
  for (const attempts of [-1, 1.5, "1"]) {
    const payload = { ...subtaskChanged.payload, attempts };
    assertRefused(TaskEventSchema, { ...subtaskChanged, payload }, "payload.attempts");
  }
});

type JsonSchema = { readonly [key: string]: unknown };
const jsonSchema = (schema: z.ZodType) => z.toJSONSchema(schema) as JsonSchema;
const PATTERNS = [EventIdSchema, TaskIdSchema, SubtaskIdSchema, TaskRequestIdSchema,
  TimestampSchema].map((schema) => jsonSchema(schema)["pattern"]);

/**
 * The places in a schema that accept anything but the four kinds of ID, a timestamp, fixed words
 * and whole numbers. It knows the forms that are fine, so a new one is found and not missed.
 */
function openPlaces(schema: JsonSchema, path = "event"): string[] {
  const { type, properties, items } = schema;
  if ("const" in schema || "enum" in schema || type === "integer") return [];
  if (type === "string" && PATTERNS.includes(schema["pattern"])) return [];
  const choices = schema["oneOf"] ?? schema["anyOf"];
  if (Array.isArray(choices)) {
    return choices.flatMap((choice, index) => openPlaces(choice, `${path}.${index}`));
  }
  if (type === "array" && items && !("prefixItems" in schema)) {
    return openPlaces(items as JsonSchema, `${path}.*`);
  }
  if (type === "object" && properties && schema["additionalProperties"] === false) {
    return Object.entries(properties)
      .flatMap(([name, value]) => openPlaces(value, `${path}.${name}`));
  }
  return [path];
}

test("an event has no place for text that somebody wrote", () => {
  const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
  assert.deepEqual(PATTERNS.slice(0, 4),
    ["event", "task", "subtask", "request"].map((kind) => `^${kind}_${uuid}$`));
  assert.equal(typeof PATTERNS[4], "string");
  assert.deepEqual(openPlaces(jsonSchema(TaskEventSchema)), []);
});

test("the check for such places finds them", () => {
  const places = openPlaces(jsonSchema(TaskSchema), "task");
  for (const place of ["task.request.objective", "task.failure.code", "task.failure.message",
    "task.cancellation.reason"]) {
    assert.ok(places.includes(place), `did not find ${place}`);
  }
  const { code } = FailureSchema.unwrap().shape;
  const others = { code, text: z.string(), list: z.array(z.string()), any: z.unknown(),
    tuple: z.tuple([z.string()], TaskStatusSchema),
    record: z.record(z.string(), TaskStatusSchema), open: z.looseObject({}), number: z.number() };
  for (const [name, schema] of Object.entries(others)) {
    const found = openPlaces(jsonSchema(z.strictObject({ to: TaskStatusSchema, [name]: schema })));
    assert.equal(found.length, 1, `did not find ${name}`);
  }
});

test("there are four kinds of events, and none of them is about an approval", () => {
  const kinds = TaskEventSchema.options.map((option) => option.unwrap().shape.type.value);
  assert.deepEqual(kinds,
    ["task.created", "task.status_changed", "subtask.plan_saved", "subtask.status_changed"]);
});
