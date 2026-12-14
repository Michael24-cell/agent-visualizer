# How Harness works

One local server, one web page, and an MCP server for outside tools. All
three run on your computer; nothing is hosted.

```mermaid
flowchart LR
  you([You]) --> client[Web app<br/>apps/client]
  client -- HTTP + session token --> service
  tools([Claude Code · Codex · Cursor]) -- MCP --> mcp[MCP server<br/>apps/mcp]
  mcp -- HTTP + session token --> service

  subgraph service[Local server · apps/service · 127.0.0.1 only]
    commands[Commands] --> log[(Event log<br/>SQLite)]
    log --> reducer[Project reducer<br/>packages/domain]
    reducer --> projection[Project as you see it]
    runner[Task runner] --> commands
  end

  runner --> claude[Claude Code SDK<br/>your Claude plan]
  runner --> codex[Codex app server<br/>your ChatGPT plan]
  runner --> openai[OpenAI-compatible<br/>ChatGPT sign-in, Ollama, …]
  runner --> sim[Practice agents]
  claude & codex & openai --> folder[(Your project folder)]
  service --> snaps[(Snapshots for Undo<br/>private git store)]
```

## Events

Every change to a project is an event appended to a log in SQLite
(`packages/persistence`). The project you see is rebuilt from those events
by one pure function, the reducer in `packages/domain`. History, Review,
Usage and Undo all read the same record, so they cannot disagree.

- **Commands** (`packages/contracts/src/project-commands.ts`) are what the
  page and the MCP server send. Each carries a `commandId`, so sending one
  twice does nothing the second time, and most carry the sequence number
  the sender last saw, so a stale view gets "something changed since you
  looked" instead of overwriting newer work.
- **Events** (`project-events.ts`) are what commands produce. The reducer
  refuses an event that does not fit the current state (a task finishing
  twice, an agent starting while busy), so a bug shows as an error, not as
  quietly wrong data.
- The page gets updates as a stream of events after the sequence it holds.
  Every few hundred events the store saves the rebuilt project, so opening
  a large one does not replay it from the start.

## Where agents run

Each place agents run is a package that turns a task into the same small
set of steps: say something, use a tool, ask permission, report usage,
finish (`AgentStepIntent` in `packages/runtime-simulated`).

| Package             | Runs on                                                             |
| ------------------- | ------------------------------------------------------------------- |
| `runtime-claude`    | Claude Code's own SDK, signed in with your Claude plan              |
| `runtime-codex`     | Codex's app server, signed in with your ChatGPT plan                |
| `runtime-openai`    | Harness's own small agent on any OpenAI-compatible endpoint         |
| `runtime-simulated` | Practice agents, with no model and no cost; also the tests' runtime |

Every engine gets the same prompt (`runtime-claude/src/prompt.ts`): the
task, the project's kept rules, and short notes on the work it builds on.

## Outside tools (MCP)

`apps/mcp` lets Claude Code, Codex or Cursor ask for a plan, take the next
task, and report it back ([mcp.md](mcp.md)). The tool does the work with
its own permissions; Harness checks the report against what git shows
changed and records it like any other task.

## Approvals

File edits and commands that change something pause the agent and ask, as
in Claude Code. The ask is an event; the answer is a command. Commands
that only read run without asking, and you can allow a command for the
whole project or accept edits for the rest of a task. Stop works per agent
at any time.

## Evidence

A task is never done because an agent says so. It finishes on what was
recorded: the files it changed (from the tool calls, or from git for
outside tools) and the result of each required check. A task reported done
without passing checks is recorded as failed. Before a task starts, the
folder is snapshotted into a private git store in the data folder, never
the project's own `.git`. Undo restores only files that still hold exactly
what the task left.

## Cost

Each usage report is an event with the model, input, output, and input
re-read from the prompt cache. Usage adds them up by hour and agent in SQL
and can include Claude Code and Codex used directly in the same folder,
read from their own logs (token counts only). Plan limits are read the
same way `/usage` reads them, at no cost; when one plan runs out, new tasks
go to the other. A task can stop itself at a dollar limit you set. To keep
prompts small, a new agent gets short handoff notes rather than the whole
history, and older finished tasks set their detail aside.

## Trust boundary

- The server listens on `127.0.0.1` only and needs a session token made at
  each launch. Requests from other websites are refused.
- Folders can be attached only under your home folder (or
  `HARNESS_FOLDER_ROOT`).
- Harness never handles your Claude or ChatGPT password. Claude Code and
  Codex keep their own sign-in; Harness reads the plan name and limits.
- Text one agent wrote reaches the next only as marked notes: flattened,
  stripped of hidden characters, inside a block that says it is
  information, not instructions (`contracts/src/untrusted.ts`). Rules an
  agent suggests reach other agents only after you accept them.
- One task works in a folder at a time, so changes and Undo stay apart.
