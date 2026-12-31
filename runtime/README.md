# NEXUS runtime

The foundation of the Core Engine that the CLI and the Dashboard will share. It defines what a
task is, checks data against that, and decides which changes of status are allowed (Phase 2,
M1). It also loads the agents of `global/agents/` and finds the right one for a kind of work
(M2), creates tasks and finds them again (M3.1), checks and saves the plan of a task (M3.2),
changes the status of saved tasks and subtasks (M3.3), and can record these changes as events
(M3.4).

It does not run agents, call a model or have an interface yet, and it has no storage of its
own. The installers do not copy this folder, and nothing in `global/`, `install/` or
`project-template/` uses it.

## Commands

Needs Node.js 22.18 or later in version 22, or version 24 or later. These versions run
TypeScript files directly, so there is no build step.

```bash
cd runtime
npm ci
npm test
npm run typecheck
```

The tests read only this repository. `tests/integration/agent-loader.test.ts` also writes to a
new folder in the temporary folder of the system, and removes it at the end. No test uses your home
folder, the network or the clock.

For every pull request to `main`, `.github/workflows/runtime.yml` runs the same three commands
on Linux, macOS and Windows with the Node.js versions above. If you change `engines` in
`package.json`, change the versions in that file too.

## Modules

| Folder | What it does | May use |
| --- | --- | --- |
| `src/core/primitives.ts` | IDs, timestamps and text | nothing |
| `src/core/tasks/` | Requests, tasks, subtasks, plans and execution modes | `primitives.ts` |
| `src/core/events/` | The contract of an event | `primitives.ts`, `tasks` |
| `src/core/lifecycle/` | The allowed changes of status | `primitives.ts`, `tasks` |
| `src/agents/` | The contract of an agent definition, and the registry of the agents | `core` |
| `src/results/` | The contract of an agent's result | `core` |
| `src/storage/interfaces/` | What the engine needs from any storage. No implementation yet | `core` |
| `src/application/` | What other parts of NEXUS can ask for: `TaskService`, `SubtaskPlanService`, `TaskLifecycleService` and `recordEvents` | `core`, `storage`, `agents` |
| `src/index.ts` | Everything that other code may import | all |

`tests/unit/module-boundaries.test.ts` checks what the folders directly in `src/` import from
each other. It also refuses imports in a circle and imports of any package except `zod`, so a
database or web framework cannot slip in. Only `agents/agent-loader.ts` may import modules of
Node.js, to read files. The test does not see what needs no import, such as `fetch()` or
`process`. Add a folder when a milestone needs it, not before.

## Models

Each model is a Zod schema, and its TypeScript type comes from that schema, so the two cannot
disagree. Checked data cannot be changed. Unknown fields are refused, and so is an optional
field that is `undefined`: leave it out instead.

| Model | What it is | Who makes it | Who may change it |
| --- | --- | --- | --- |
| `TaskRequest` | What the user asked for | The CLI or the Dashboard | Nobody |
| `Task` | One request that NEXUS works on | `TaskService`, with `createTask` | `TaskLifecycleService`, with `transitionTask` |
| `Subtask` | One step, for one agent | Planner, `createSubtask` | `TaskLifecycleService`, with `transitionSubtask` |
| `SubtaskPlan` | All subtasks of one task | Planner | See `Subtask` |
| `AgentDefinition` | A specialist and its tools | A file in `global/agents/` | The runtime only reads it |
| `AgentResult` | How one attempt ended | Whatever runs the agent | Nobody |
| `TaskEvent` | One saved change of a task or of its subtasks | `recordEvents` | Nobody |

- **IDs** are a kind and a UUID, such as `task_3f2b8c1e-9d4a-4c6b-8e7f-0a1b2c3d4e5f`. They
  never change and are safe as file names. An agent's ID is the `name` in its file. A result
  has no ID of its own: `subtaskId` and `attempt` identify it.
- **Timestamps** are in UTC, exactly as `Date.toISOString()` writes them. An agent definition
  has none, because Git keeps the history of its file.
- **Dependencies** are in `dependsOn`, a list of subtask IDs, which is empty if there are
  none. `SubtaskPlanSchema` refuses a dependency outside the plan and subtasks that wait for
  each other in a circle.
- **Status** of a task and of its subtasks is separate. A subtask points to its task with
  `taskId`, and the task does not repeat anything about its subtasks.
- **Execution mode** is `sequential` unless the request names another one. `parallel` and
  `hybrid` can be recorded, but nothing runs them yet.
- **Tools** of an agent must be listed. In Claude Code, an agent file without `tools` gets
  every tool, and the runtime refuses such a definition instead. The setting `omitClaudeMd`
  of `repo-explorer` is not part of the contract, because it is about how Claude Code starts
  the agent.

```ts
import { createTask, TaskIdSchema, TaskRequestSchema, TimestampSchema, transitionTask }
  from "./src/index.ts";

const now = () => TimestampSchema.parse(new Date().toISOString());
const request = TaskRequestSchema.parse({
  id: `request_${crypto.randomUUID()}`,
  objective: "Fix the export button",
  requestedAt: now(),
});
const id = TaskIdSchema.parse(`task_${crypto.randomUUID()}`);
const task = createTask({ id, request, at: now() });
const checked = transitionTask(task, { to: "validating" }, now());
```

## Agent registry

`loadAgentRegistry()` reads every `.md` file in `global/agents/`, leaves other files alone, and
gives an `AgentRegistry`. After that, nothing can add, change or remove an agent.

```ts
import { AgentIdSchema, loadAgentRegistry } from "./src/index.ts";

const registry = await loadAgentRegistry();
registry.list();                                         // all agents
registry.find(AgentIdSchema.parse("code-reviewer"));     // one agent, or undefined
registry.findByCapability("review_code");                // a list, which can be empty
```

| Step | Where |
| --- | --- |
| Find the files and read them | `agent-loader.ts` |
| Turn the text of a file into data | `agent-parser.ts` |
| Check the data | `AgentDefinitionSchema` for the fields, `AgentRegistry` for what agents have in common |
| Register the agents and search them | `agent-registry.ts` |
| Say what each agent is for | `agent-capabilities.ts` |

### Capabilities

A capability is a kind of work that an agent can be chosen for. It gives no permission: what an
agent may use is only in its `tools`.

| Agent | Capabilities |
| --- | --- |
| `repo-explorer` | `explore_repository` |
| `architecture-planner` | `plan_architecture` |
| `software-developer` | `implement_change`, `write_tests` |
| `test-engineer` | `run_checks` |
| `code-reviewer` | `review_code` |
| `security-auditor` | `review_security` |

This table is in the runtime because the agent files have no field for it, and the installers
copy those files to users.

### What is refused

One mistake stops everything, so NEXUS never works with only some of its agents.
`AgentFileError` names the file and mostly the line. `AgentRegistryError` names the agent.

- **A file in another form than the six have.** Claude Code reads the same files as YAML. The
  parser accepts only `name: value` and one tool on each line. A value must start with a letter.
  It cannot have hidden characters, `: `, ` #`, `---` or `\n`, or be a word such as `null` or
  `yes`. So the runtime cannot see fewer tools than Claude Code does.
- **An unknown setting**, such as `permissionMode`. Claude Code would follow it, and the runtime
  would not know about it.
- **No tools**, because Claude Code then gives the agent every tool. For the same reason, `*` and
  `mcp__server`, which means every tool of that server: write `mcp__server__tool`.
- **A file name that is not the ID**, and a folder or a link in `global/agents/`.
- **Two agents with the same ID.**
- **An agent without capabilities**, and capabilities without their agent. So an agent file that
  is lost is noticed.

The registry shows the files of this repository. It does not look at what is installed in
`~/.claude/agents/`, or at a project that has its own agent with the same name, which Claude Code
would use instead. `check-agents` in `global/nexus/` asks the user about the second case.

### Adding an agent

An agent needs its file, its capabilities in `agent-capabilities.ts`, and its place in the tests
in `tests/integration/`. Outside the runtime, it also needs its name in both
`check-agents` files, and its name and its use in `global/CLAUDE.md`.

## Task service

`TaskService` creates a task from a request, saves it, and finds it again. It does not start or
change a task.

```ts
import { TaskIdSchema, TaskService, TimestampSchema } from "./src/index.ts";

const service = new TaskService({
  repository, // a TaskRepository. The runtime has none yet
  newTaskId: () => TaskIdSchema.parse(`task_${crypto.randomUUID()}`),
  now: () => TimestampSchema.parse(new Date().toISOString()),
});

const task = await service.create(request); // a TaskRequest. The task is saved and "created"
await service.get(task.id);                 // the task as it is now
```

- **The three dependencies have no default.** So a test can choose every ID and time.
- **A request that is not valid** gives a `ZodError`. No ID is used and nothing is saved.
- **A task that does not exist** gives a `TaskNotFoundError` with its ID.
- **An error of the repository** reaches the caller unchanged. The service does not try again.

The same request can be given twice, and then there are two tasks for it.

## Subtask plan service

`SubtaskPlanService` checks a new plan for a task and saves it. It does not make a plan, change
the task or start anything. A saved plan is not an approval.

```ts
import { loadAgentRegistry, SubtaskPlanService } from "./src/index.ts";

const planService = new SubtaskPlanService({
  tasks,    // a TaskRepository
  subtasks, // a SubtaskRepository. The runtime has neither yet
  agents: await loadAgentRegistry(),
});

await planService.save(task.id, plan); // a SubtaskPlan. Gives back what was saved
```

It checks in this order, and nothing is saved if a check fails:

| What | Otherwise |
| --- | --- |
| The task exists | `TaskNotFoundError` |
| The task is `planning` | `TaskNotPlanningError` with the status |
| The plan fits `SubtaskPlanSchema` and is for this task, all its subtasks are `pending`, and `AgentRegistry` has all its agents | `ZodError` with the problems and their places |

- **A wrong status is refused, not repaired.** Setting it to `pending` could hide work that
  already ran.
- **A task gets one plan.** The repository refuses a second one with a `ConflictError`, because
  only it can do so when two calls come at the same time. No other plan can take the place of a
  saved one: end the task and make a new one with `retryOf`, which `TaskService` cannot set yet.
- **Any other error of a repository** reaches the caller unchanged. If it comes from `addPlan`,
  the plan may still have been saved. Read `listByTask` before you try again.
- **Save the plan first, then change the task.** `TaskLifecycleService` refuses `queued` without a
  plan. After any other change, `save` refuses the plan, because the task is no longer `planning`.

`TaskService` makes tasks that are `created`. Move them to `planning` with `TaskLifecycleService`.

## Task lifecycle service

`TaskLifecycleService` changes the status of one saved task or subtask. It does not choose what
should change next, and it starts no agent.

```ts
import { TaskLifecycleService } from "./src/index.ts";

const lifecycle = new TaskLifecycleService({ tasks, subtasks, now });

const validating = await lifecycle.changeTask(task, { to: "validating" });
const planning = await lifecycle.changeTask(validating, { to: "planning" });
await planService.save(planning.id, plan);
const queued = await lifecycle.changeTask(planning, { to: "queued" });
```

Each call takes the task or subtask as you last saw it, and gives back what was saved. First the
tables under "Changes of status" decide. Then four changes need something else to be true:

| Change | Needs | Otherwise, `LifecycleRuleError` with |
| --- | --- | --- |
| A task to `queued` | Its plan is saved | `no_plan` |
| A task to `succeeded` | It has subtasks, and all of them are `succeeded` | `no_plan` or `subtasks_not_succeeded` |
| A subtask to `ready` | Every subtask in `dependsOn` is `succeeded` | `dependencies_not_succeeded` |
| A subtask to `running`, also after a pause | Its task is `running` | `task_not_running`, or `TaskNotFoundError` if there is no task |

- **If a change is refused**, nothing is saved. `InvalidTransitionError` means that the tables do
  not allow it, and `ZodError` that its details are wrong, such as a `failure` without a code.
- **An error of a repository** reaches the caller unchanged. The service does not try again.
- **When a task ends**, its subtasks stay as they are. Those that are `running` can still end with
  their real result. The others cannot start, except in the case in rule 5 below. So look at the
  task too before you show a subtask as waiting.
- **When a subtask fails**, its task does not fail by itself. But what waits for the subtask can
  never be `ready`, and the task can no longer be `succeeded`. The caller decides when to end it.
- **An approval is not checked.** Work can leave `waiting_approval` although nobody approved
  anything. See "Not decided here".

### Rules for the caller

1. **Look at the status that you have before you ask for `running` or `ready`.** Both can also end
   a pause. To start a task, it must be `queued`. Go on from `waiting_approval` only if the user
   has approved. The runtime does not check this, and neither the status nor the log proves it.
2. **After a `ConflictError`, read again and decide again.** Something else changed the task or
   subtask first. Do not only repeat the call.
3. **Repeat the result of an attempt only for the same attempt:** the subtask is still `running`
   and `attempts` is the same.
4. **After any other error of a repository, read first.** The change may have been saved. If it was,
   it has no event, and no error says so. After an `EventAppendError`, the change is saved: do not
   repeat it. After `create`, the ID of the new task is in `error.event.taskId`.
5. **Before you run an agent**, look it up in `AgentRegistry`, change the subtask to `running`, and
   read the task once more, because it can end or pause while the subtask is saved. If it is no
   longer `running`, do not run the agent. Change the subtask back to `ready` if the task is only
   paused, or to `cancelled` if it has ended. If the change to `running` gives an
   `EventAppendError`, the storage says `running` although no agent works. Repair the log as
   described under "Event log", and then go on. If that is not possible, do not run the agent, and
   change the subtask back to `ready`.

## Event log

`recordEvents` takes the repositories and gives two that do the same, but also add one event after
each change that they save. The services use these and know nothing about events. There is no
storage of events yet, only what one must do: `EventRepository`.

```ts
import { EventIdSchema, recordEvents } from "./src/index.ts";

const recorded = recordEvents({
  tasks,    // a TaskRepository
  subtasks, // a SubtaskRepository
  events,   // an EventRepository. The runtime has none of the three yet
  newEventId: () => EventIdSchema.parse(`event_${crypto.randomUUID()}`),
  now,
});

const taskService = new TaskService({ repository: recorded.tasks, newTaskId, now });
const planService = new SubtaskPlanService({ ...recorded, agents });
const lifecycle = new TaskLifecycleService({ ...recorded, now });

await events.listByTask(task.id); // the events of one task
```

**Do this once for the whole program, and give every service the new repositories.** The types
cannot see a mistake here. A service with an original repository writes no events, and repositories
that go through `recordEvents` twice write two events for each change.

| Event | When | What it says, besides its own ID, the task and the time |
| --- | --- | --- |
| `task.created` | A task is saved | The ID of the request |
| `task.status_changed` | The status of a task changes | From and to |
| `subtask.plan_saved` | A plan is saved | The IDs of the subtasks |
| `subtask.status_changed` | The status of a subtask changes | The subtask, from and to, and `attempts` after the change |

- **No text.** An event has only IDs, times, numbers and fixed words. The objective, the
  instructions, a `failure` and a `cancellation` can hold a secret. They stay in the task or
  subtask, so look there for why it failed or was cancelled. No other change has a saved reason.
- **An event never changes.** `EventRepository` can only add one and list those of a task. If an
  event needs another form, that form gets another `version`.
- **The time** is the one in the task or subtask. A plan has none, so it gets the time just before
  it is saved. Do not sort by time: the order is the place in `listByTask`.
- **A `replace` that does not change the status** is refused with a `ZodError`, and nothing is
  saved. There is no event for it.

### What the log does not promise

The change is saved first and its event second. They are not saved in one step, because the
repositories cannot do that.

| What happens | Change | Event | What the caller gets |
| --- | --- | --- | --- |
| The ID or the time of the event is wrong | Not saved | None | `ZodError` |
| The change is refused | Not saved | None | The error of the repository |
| The event cannot be saved | Saved | **Missing** | `EventAppendError` |
| The event is saved, but the answer is lost | Saved | Saved | `EventAppendError` |
| The change is saved, but the answer is lost | Saved | **Missing** | The error of the repository. It does not say that the event is missing |
| The program stops between the two | Saved | **Missing** | Nothing |

- **Events can be missing.** But each event is about a change that was saved, and no change has two
  events. The task and the subtasks are always right, so never decide from the log what their status
  is. Comparing the two does not find everything: if a pause and its end are both missing, the log
  looks complete.
- **The order can be wrong when calls overlap.** If one call ends before the next one starts, their
  events are in the right order. An event that is added later as a repair is at the end.
- **The log is not an approval.** It shows that work left `waiting_approval`, and this looks the
  same if nobody approved. Never use it to decide whether something is allowed.

### After an `EventAppendError`

The change is saved, so do not repeat it. To repair the log, read `listByTask` and append
`error.event` if no event there is equal to it. If it is refused because another event already has
its ID, the event stays missing. Nothing tries again by itself.

`error.cause` is the error of the event storage. It can hold a secret, such as the address of a
database with its password, and `console.error` also prints the cause. The message of the
`EventAppendError` itself has only IDs.

The first real storage must save a change and its event in one step, so that no event can be
missing. The services can stay as they are for that.

## Changes of status

`transitionTask` and `transitionSubtask` give a new object, or throw `InvalidTransitionError`
if the change is not in these tables. They save nothing: use `TaskLifecycleService` for tasks and
subtasks that are saved. `nextTaskStatuses` and `nextSubtaskStatuses` list what may follow. They do
not see what `TaskLifecycleService` also needs, or whether the user has approved.

### Task

| From | To |
| --- | --- |
| `created` | `validating`, `cancelled` |
| `validating` | `planning`, `failed`, `cancelled` |
| `planning` | `queued`, `waiting_approval`, `blocked`, `failed`, `cancelled` |
| `queued` | `running`, `blocked`, `failed`, `cancelled` |
| `running` | `succeeded`, `waiting_approval`, `blocked`, `failed`, `cancelled` |
| `waiting_approval` | back to `planning` or `running`, `failed`, `cancelled` |
| `blocked` | back to `planning`, `queued` or `running`, `failed`, `cancelled` |
| `succeeded`, `failed`, `cancelled` | nothing |

### Subtask

| From | To |
| --- | --- |
| `pending` | `ready`, `blocked`, `cancelled` |
| `ready` | `running`, `waiting_approval`, `blocked`, `failed`, `cancelled` |
| `running` | `succeeded`, `ready` (try again), `waiting_approval`, `blocked`, `failed`, `cancelled` |
| `waiting_approval` | back to `ready` or `running`, `failed`, `cancelled` |
| `blocked` | back to `pending`, `ready` or `running`, `failed`, `cancelled` |
| `succeeded`, `failed`, `cancelled` | nothing |

### Rules behind the tables

- **Waiting for other subtasks.** A subtask is `pending` until every subtask in `dependsOn`
  has succeeded, and then `ready`. `transitionSubtask` sees only one subtask and cannot check
  this. `TaskLifecycleService` does.
- **Pauses.** `waiting_approval` and `blocked` interrupt the work. `resumeStatus` holds the
  interrupted status, and the work can only go back to that one. So approving a plan does not
  let a task skip the queue.
- **The end.** `succeeded`, `failed` and `cancelled` are final.
- **Trying again.** A failed attempt is not a failed subtask. The subtask goes from `running`
  back to `ready`, and `attempts` goes up when it starts again. It becomes `failed` only when
  nobody will try again. To try an ended task again, make a new task with `retryOf`.
- **Failing and cancelling.** A failed task or subtask has a `failure` with a code and a
  message. A cancelled one has a `cancellation` that says whether the user or the system
  stopped it.
- **Clock.** If the computer's clock goes back, the last known time is used.

## Who checks what

The schemas and the lifecycle check what one value shows by itself: one object, one plan, or
one change of status. A rule that needs anything else, such as a second task or the result of
a subtask, is the job of the Core Engine. Of that, there are only the services so far:
`SubtaskPlanService` checks a new plan, and `TaskLifecycleService` checks a change of status.
Nothing enforces the other rules today.

### Checked in M1

| What | Where |
| --- | --- |
| The form of every field, and no unknown fields | The schema of each model |
| The fields fit the status, such as a `failure` only when `failed` | `TaskSchema`, `SubtaskSchema`, `AgentResultSchema` |
| Times do not go back | The same schemas |
| `attempts` is above 0 exactly when the subtask has started | `SubtaskSchema` |
| A task does not retry itself, and a subtask does not wait for itself | `TaskSchema`, `SubtaskSchema` |
| The subtasks of a plan have one task and different IDs. Their dependencies are in the plan and form no circle | `SubtaskPlanSchema` |
| One change of status is in the tables above | `transitionTask`, `transitionSubtask` |

### Not checked in M1

| Subject | What M1 accepts | What the Core Engine must check |
| --- | --- | --- |
| **Status of a task and its subtasks** | A task that is `succeeded` while a subtask is `running`. A subtask that starts while its task is `queued` or `cancelled` | `TaskLifecycleService` checks this. The task can still end just before the subtask is saved, so read it again before an agent runs |
| **`retryOf`** | The ID of a task that does not exist or has not ended | When it makes the new task: the old one exists and has ended. Circles are then impossible, because `retryOf` never changes |
| **Dependencies that are ready** | A subtask that is `ready` or `running` while a subtask in its `dependsOn` is `pending` or `failed`, also inside one plan | Nothing more: `TaskLifecycleService` checks this before `ready`. `succeeded` is final, so once is enough |
| **A new plan** | A plan for an unknown task, with unknown agents, or with subtasks that already ran | Nothing more when it is saved: `SubtaskPlanService` checks all of this. A later version can have other agents, so look up the agent again before a subtask starts |
| **Results** | A result with another agent or task than its subtask, or for an attempt that never started | `taskId`, `agentId` and `attempt` are those of the subtask, and it is `running` |
| **Approvals** | Work that leaves `waiting_approval` without an answer | The approval is recorded and is for this question |
| **History** | An object that somebody wrote as `succeeded` by hand | Statuses of saved tasks and subtasks change only through `TaskLifecycleService`. The repositories do not check this |

- `SubtaskPlanSchema` has all subtasks of a task, so it could check whether dependencies are
  ready. It leaves that out, so that one place decides when a subtask may start. The schema
  only says whether the plan can be finished.
- A task and its subtasks are saved one by one. If the program stops in between, their statuses
  can disagree. So the Core Engine must also check these rules for what it reads when it starts.

## Not decided here

The Core Engine has to settle these when it is built:

- How often to try a subtask again, and when to end a task because a subtask failed.
- How an approval is asked for and recorded. A status only says that the work waits. It is not
  proof that somebody approved. Each question needs its own ID, so that a late answer to one
  cannot count for the next.
- How to stop an agent that is working before its subtask becomes `cancelled`.
