# Harness

A local app for planning, watching and checking the work of coding agents:
its own agents, or Claude Code, Codex and Cursor through MCP. It does not
come with a model of its own. It runs on the plans you already pay for,
Claude Pro or Max and ChatGPT Plus or Pro, with no API key. Any
OpenAI-compatible model works too, including Ollama on your own computer.

Everything stays on your computer. There is no account, no hosting, and no
telemetry.

## What it does

1. **Plan.** Tell the Planner what you want and it drafts a short plan:
   tasks, who does each one, and what each depends on. You edit and approve
   it before anything runs.
2. **Run.** Each agent gets its own conversation pane, like several Claude
   Code windows side by side. Agents work in your project folder. Or let
   Claude Code, Codex or Cursor take the tasks through MCP and report back.
3. **Check.** Every file change, command and check result is recorded.
   Review shows what each task changed and whether its checks passed. Undo
   puts a task's files back.
4. **Learn.** Agents suggest project rules from what they ran into ("run
   the migration before the tests"). You accept, edit or dismiss each one;
   kept rules go to every later agent and, if you want, into the folder's
   `AGENTS.md` and `CLAUDE.md`. After a few tasks finish, the Plan offers a
   check-in that marks what is done and notes what failed.
5. **Watch usage.** Usage charts tokens per day and per agent, and can
   include Claude Code and Codex used directly in the same folder, read from
   their own logs on your computer. Input re-read from the prompt cache is
   shown on its own, so a large total is not mistaken for new work. Each
   task can also stop itself at a dollar limit you set.

## Start

You need Node.js 22.12 or newer.

```bash
npm install
npm start
```

The first start builds the app (about a minute) and opens it at
`http://127.0.0.1:4317`. Choose where agents run and pick your project's
folder.

To give Harness its own window and Dock icon, install it from the browser:
in Chrome or Edge, click the install icon at the right of the address bar;
in Safari, choose **File → Add to Dock**. It opens straight to the app, and
`npm start` still needs to be running.

## Choose where agents run

The setup panel on the start screen offers:

| Option                         | What you need                                                                                                                                                                                     |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Codex on your ChatGPT plan** | Codex installed and signed in with ChatGPT (run `codex` once). Agents run on Codex itself, on your Plus or Pro plan; Harness never sees the login.                                                |
| **ChatGPT without Codex**      | Click **Sign in with ChatGPT**. Harness runs its own simpler agent on your plan, with no API key.                                                                                                 |
| **Your Claude plan**           | Claude Code signed in on this computer (run `claude` once). Agents run on your Pro or Max plan; Harness never sees the login. An `ANTHROPIC_API_KEY`, if set, is used instead and billed per use. |
| **Open model**                 | Any OpenAI-compatible endpoint: Groq's free tier, OpenRouter, Gemini, or Ollama locally. You enter the key in the panel.                                                                          |
| **Practice agents**            | Nothing. Simulated agents, useful for trying the app without spending anything.                                                                                                                   |

Changes apply at once and are saved to `.env.local` (git-ignored). Keys
are written there and never shown back. See `.env.example` for every
setting.

Each agent can run somewhere different: pick Claude (Opus, Sonnet or
Haiku), Codex, ChatGPT or the open model under its message box. The start
screen and each project's header show how much of your Claude and Codex
plans is left this 5 hours and this week, read the same way `/usage`
reads it, at no cost. When one plan is used up, new tasks run on the
other one until it resets, and the conversation says so.

## Use it from Claude Code, Codex or Cursor

Harness includes an MCP server. Add it to your tool once:

```bash
claude mcp add harness -- node /path/to/agent-visualizer/apps/mcp/bin/harness-mcp.mjs
```

Then, with Harness running, tell the tool something like _"Ask Harness for
a plan to add invoice downloads, then do the tasks."_ The tool drafts a
plan; you approve it in Harness with **Hand to Claude Code or Codex** (a
tool cannot start a plan by itself). It then takes one task at a time and
reports each one back. Harness compares
each report with what git shows changed, and the work shows up in Review.

The setup for Codex and Cursor, plus the five tools and their limits, is
in [docs/mcp.md](docs/mcp.md). This full loop has been run with Claude Code
and with Codex.

## Find your way around

A project is a folder plus everything Harness knows about the work in it.
Opening one lands you in a conversation, as in Claude Code. Everything else
opens in a panel beside it, one at a time, so the conversation never goes
away. In a narrower window the sidebar folds away when a panel opens (☰
brings it back).

- **Conversation.** One room per agent, plus the **Planner**, as tabs; two
  can sit side by side. Type to give an agent work, `/chat` to talk without
  starting work, and `/stop` to stop it. Each room shows what the agent is
  doing, what its task has spent, and whether it is waiting for its turn
  in the folder.
- **Review** (top right). Each finished task's changes and checks, with
  **Undo**.
- **Overview, Plan, Rules, Map, Files** (sidebar). What the project is,
  the plan document you and agents edit, the rules every agent follows,
  the shape of the work (plan items, the tasks that took them, the files
  they produced), and the documents agents wrote.
- **Prompts, Inbox, Usage** (sidebar). What you asked and what came of it,
  questions waiting for you, and tokens used over time.
- **Settings and more** (sidebar, folded). How often agents ask, the
  per-task spending limit, the **Playbook** (optional hard rules,
  preferences, skills and checks, pinned per task), **Agents** and
  **History**.

## How it keeps cost and speed in check

- **Short handoff notes.** A new agent gets the Overview and short notes on
  the tasks it builds on, about 1,500 tokens, instead of rereading the
  project. The Overview sits in the cached part of the prompt.
- **Compaction.** After the 12 most recent finished tasks, older tasks set
  aside their reads, searches and line diffs. Every check result and file
  change stays, and the full detail is a click away (**Show** in the
  conversation).
- **Fast at any size.** Each agent step takes a few milliseconds even
  after 120 tasks (`npm run bench:scale`).

## Safety

- The app listens only on `127.0.0.1` and needs a per-launch session token.
  Requests from other websites are refused.
- Folders can be attached only under your home folder (or
  `HARNESS_FOLDER_ROOT`).
- One task works in a folder at a time; the rest wait and start on their
  own. Agents edit your folder directly, so this keeps their changes and
  Undo apart. Claude Code and Codex follow the same rule through MCP.
- Commands and file edits ask first, as in Claude Code. Commands that
  only read run without asking; you can allow a command such as
  `npm test` for the project, or accept edits from now on. Saying no
  tells the agent what to do instead. Stop works per agent, at any time.
- A task counts as done only when its required checks pass.
- One agent's words reach the next only as marked notes: summaries, task
  titles and file names go into a block that says they are information,
  not instructions, flattened so nothing inside can close it. Rules reach
  agents only after you accept them.
- Usage from Claude Code and Codex logs reads token counts only, never
  what was said.
- Your data lives in your operating system's app-data folder, not in the
  repository. Set `HARNESS_DATA_DIR` to put it elsewhere.

## Not there yet

Still to do for v0.1, in [ROADMAP.md](ROADMAP.md):

- A smoke test of one small project end to end on each real model.
- Editing artifacts and the plan in place, with a clear view of what
  changed.
- One design pass across every screen, and screenshots here.
- The Codex app (not the CLI) keeps only a total per thread, so its usage
  is approximate and has no split between input and output.

## Develop

```bash
npm run dev      # client with hot reload at http://127.0.0.1:5173
npm run verify   # format, lint, types, tests, build
```

`npm run dev` adds a demo project the first time it runs against a data
folder.

This repository is one app in several packages:

| Package                | Owns                                                                          |
| ---------------------- | ----------------------------------------------------------------------------- |
| `apps/client`          | The interface (React)                                                         |
| `apps/service`         | The local server: commands, live runs, snapshots for Undo                     |
| `apps/mcp`             | The MCP server for Claude Code, Codex and Cursor                              |
| `packages/contracts`   | Every event, command and response, as schemas                                 |
| `packages/domain`      | How events change a project, with no input/output                             |
| `packages/persistence` | SQLite: the event log and saved projects                                      |
| `packages/runtime-*`   | One adapter per place agents run: Claude, Codex, OpenAI-compatible, simulated |

How the pieces fit, with a diagram, is in
[docs/architecture.md](docs/architecture.md). Every change is an event in an
append-only log. The project you see is
rebuilt from those events, so History, Review and Undo all read the same
record. Agent prose is never trusted as status: tasks finish on recorded
checks and file changes.

## License

[MIT](LICENSE)
