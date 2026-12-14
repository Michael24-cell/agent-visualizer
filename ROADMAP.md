# Roadmap to v0.1

**Goal (recalibrated 2026-12-03):** the app you open instead of Claude Code
or Codex for daily work. It runs on the plans you already pay for, keeps every
agent in one window, and is pleasant enough that working in it is not a chore.
Then a stranger can clone it and see the same.

## What v0.1 is

A local app for planning, watching and checking the work of coding agents
you already use.

1. **Plan.** Say what you want; get a short plan you can edit and approve.
2. **Run.** Agents run here on your own signed-in Claude Code and Codex
   (your Claude and ChatGPT plans), or any OpenAI-compatible model. MCP
   stays for when you are already in a terminal.
3. **Check.** See every change, whether its checks passed, and undo it.
4. **Control cost.** See what each task used, stop at a limit, and start new
   agents from short notes instead of rereading the project.

## Already in place (checked 2026-11-23)

- CI is green on the last pushed commit; locally 53 test files, 317 tests.
- A fresh clone of `dab8fdd` installs, builds and starts.
- The API refuses calls with no session (401) or a foreign origin (403), and
  `connection.json` is readable only by its owner.
- The MCP server answers a handshake, lists its tools and runs one.
- No keys found in tracked files or history; no `.env` was ever committed.

## 0. Run on what you already pay for (top priority)

Today Claude needs a pay-per-token API key, and the ChatGPT plan runs
through Harness's own agent loop, not Codex. Both change.

- [x] **Claude on your Claude plan.** Harness runs agents through your
      signed-in Claude Code (`claude auth status`; only the plan name is
      read). Tested 2026-12-03 on Claude Pro with no API key. Fixed on the
      way: edits and commands skipped the ask step on Claude (the SDK's
      `allowedTools` means "never ask"); now only reads skip it. Anthropic
      changed plan rules several times in 2026; recheck before release.
- [x] **Codex on your ChatGPT plan.** Harness runs agents on the Codex
      installed here through `codex app-server`, with Codex's own sign-in
      (only the plan name is read). Codex asks before commands and edits;
      those go to Harness's ask step. Tested 2026-12-03 on ChatGPT Plus.
      Harness's own ChatGPT sign-in stays as the fallback without Codex.
- [x] **See what really changed.** Agents often change files through the
      shell (`printf >>`, `sed -i`). After each task Harness compares its
      before and after snapshots of the folder; files the agent changed
      without reporting are added to Review ("not reported by the agent")
      and named in the conversation. Works in folders without git too.
- [x] **Asks that work like Claude Code.** Commands that only read
      (`git status`, `cat`, `sed -n`, `rg`) run without asking. A command
      ask offers "don't ask again for `npm test`" (a project rule, removable
      in the sidebar); an edit ask offers "accept edits from now on". Saying
      no takes a note, and the agent hears it and carries on instead of the
      task failing. Same on Claude, Codex and open models.
- [x] **Pick per agent.** Each pane's picker lists what is ready on this
      computer (Claude with its three models, Codex, ChatGPT, the open
      model) and applies from the agent's next task. Picking the app's own
      choice drops the override.
- [x] **Plan headroom.** The start screen lists each signed-in plan's
      5-hour and weekly limits with reset times; a project's header shows
      what is left of each ("Claude 89% · Codex 93%"). Read the way /usage
      reads them (Codex `account/rateLimits/read`, Claude's usage call), so
      checking runs no model. Each plan is asked at most once a minute.
- [x] **Switch when a plan runs out.** When a task fails, Harness asks
      that plan whether it ran out; if so it says when it comes back and
      that the next try runs on the other plan. While one plan is used up,
      new tasks run on the other signed-in plan (Claude ↔ Codex) with a
      note, and go back once it resets. Never falls back to a paid key.
- [x] **One window.** Harness installs from Chrome, Edge or Safari as its
      own app (manifest and icons), opening in its own window with a Dock
      icon. A desktop app that also starts the service is later.
- [x] **Chat first.** Opening a project lands you in its conversation;
      Review, Plan, Map and the rest open one at a time in a panel beside
      it instead of replacing it. Rooms are tabs, two side by side at most.
      Settings, Playbook, Agents and History are folded into one sidebar
      group. The Map and Review size themselves to the panel. In a narrower
      window, opening a panel folds the sidebar so the chat and the panel
      stay side by side; only a phone-sized window stacks them.

## 1. Make what is built correct

- [x] **Fix compaction before committing it.** It drops earlier check runs, so
      a task that failed then passed shows "1 passed" instead of "1 passed, 1
      failed" on Map, and 1/1 instead of 1/2 in Review. It also drops earlier
      versions of a file, which Undo reads to see whether another agent
      changed that file at the same time. Keep both facts.
      _Done when:_ tests compare Map, Review and Undo before and after.
- [x] **One writing task per folder at a time, others queue.** A waiting
      task says who it waits on and starts on its own. Outside tools count
      too: `next_task` says to try again while the folder is busy, since an
      outside tool reports every uncommitted change as its own.
- [ ] **Real-model smoke test**: one small project end to end on Claude, on
      ChatGPT and on an open model. Needs a go-ahead; it spends allowance.

## 2. AI architecture and principles

- [x] **MCP with real tools.** 2026-12-02: Claude Code (Sonnet) and Codex
      each drafted a plan, took the task, edited the file, ran the check and
      reported back; Harness recorded both as done with the right diff.
- [x] **MCP session identity.** Each MCP server process is one session; a
      task belongs to the window that took it. Another window is told the
      folder is busy and cannot report that task.
- [x] **A person approves the plan.** `next_task` no longer approves. The
      plan card has **Hand to Claude Code or Codex**; until it is clicked,
      `next_task` asks the tool to have the person approve it.
- [ ] **MCP surface**: structured results with output schemas; the Overview
      and Plan as resources; one prompt for "work from my plan".
- [x] **Treat project text as data.** Handoff notes (other agents' words,
      task titles, file and check names) go into a marked block that says
      they are information, not instructions. Each line is flattened, hidden
      and direction characters are removed, and nothing inside can close the
      block. Bounded at 300 characters a summary, 6,000 in all. Tested with
      a hostile report and hostile characters. Rule lines reach agents only
      once you accept them.
- [ ] **Measure agents, not only the planner.** Today's eval is 12 planner
      cases. Add a few end-to-end tasks scored on outcome, checks honest,
      tokens used, and stayed in folder.
- [x] **Write the architecture down**: [docs/architecture.md](docs/architecture.md),
      one page with a diagram covering events, adapters, MCP, approvals,
      evidence, cost and the trust boundary.

## 3. What you see and touch

The screens that make the four things obvious. Plain words, one place for
each thing, nothing on screen that does not help you decide or act.

- [x] **Prompt history.** ↑ and ↓ in a message box walk back through what
      you sent in that room. **Prompts** (sidebar) lists everything you asked
      in the project, newest first and searchable, each with the first
      answer and what it led to (the plan it drafted, or the task's state,
      files changed, checks and tokens). **Reuse** puts it back in that
      room's box.
- [x] **Suggested next message.** An empty message box shows the likely
      next message (answer the Planner's question with "yes" or "skip", turn
      a finished Overview into a work request, fix a failed task or a
      failing check); Tab takes it. Read from the project's state, so it
      runs no model and costs nothing.
- [x] **The panel follows the work.** In a wide window the panel beside
      the conversation shows what fits the stage: the Overview while
      setting up, the Plan while one waits, the Map while agents work, and
      Review once work fails or finishes. Opening a panel yourself stops the
      following until you close it.
- [x] **Quick start, guided setup, deep planning.** Chips in the Planner
      room (or saying "quick start", "deep planning") choose how much it
      asks first. Quick start skips the questions, says what it assumed and
      plans from the goal with the built-in planner (no model use). Deep
      planning settles every Overview question first. Fixed on the way: an
      Overview answer with a work word in it ("I can add and list them")
      started a plan instead of being recorded.
- [x] **Save the Overview as a file.** The Overview panel previews the
      exact Markdown and the path (`OVERVIEW.md` by default), says whether
      that creates a file or replaces one, and writes nothing until you
      press the button. Replacing an existing file takes a separate tick,
      and is refused if the file or the Overview changed since you looked.
      The write stays inside the folder (no `..`, no `.git`, no symlinked
      escape) and is recorded in History.
- [x] **Repeating tasks and the inbox.** Any prompt can be repeated
      (weekdays, daily, weekly, or every few hours) by one agent. Each run
      is a new task, starts within about 30 seconds of its time while
      Harness is open, and is skipped with a reason if the agent is busy or
      the project has no folder. A run missed while Harness was closed
      happens once on the next start. The Inbox lists finished work newest
      first, marks what arrived since you last looked, and holds the
      repeating list with pause, resume and remove.
- [x] **Usage.** One panel: each plan's 5-hour and weekly limits, tokens
      per day for 7, 14 or 30 days stacked by plan (Claude, ChatGPT,
      other), who used them (agents and the Planner), and the heaviest
      tasks. Added up in the database by hour from the usage records, and
      refreshed at most every 4 seconds while work runs.
- [x] **Usage from outside tools.** Opt in on the Usage panel to add
      Claude Code and Codex used directly in the project's folder, read from
      their own records here (token counts only). Claude Code and the Codex
      CLI are exact; the Codex app keeps one total per conversation, shown on
      the day it was last used. Files are read once, then from where they
      ended (a 106 MB log folder: 0.3 s first, 1 ms after).
- [ ] **Edit artifacts and the plan cleanly.** Edit in place, see what
      changed and who changed it (you or an agent), undo an edit.
- [x] **Rules it learns.** An agent that learns how something works ends
      its summary with "Rule: …" lines (any engine, outside tools too); they
      wait in Rules until you accept, reword or dismiss them. Accepted rules
      go into every agent's instructions, in the cached part of the prompt.
      At most 40, 300 characters each; dismissed ones are not proposed again.
      Rules can be saved into AGENTS.md and CLAUDE.md for Codex and Claude
      Code used directly: only Harness's marked block changes, on your click.
- [x] **Plan check-ins.** After three finished tasks (or when all work is
      finished) the Plan panel suggests edits from what was recorded, with no
      model call: features a done task covered are marked done, extra work
      is added as done, failures go under Risks. Update the Plan or not now.
- [ ] **Design pass.** One visual language across Home, workspace, Map,
      Review and Usage. Tested by someone seeing it cold. Known: the start
      screen runs off the right edge in a narrow window.

## 4. Safe and clean to publish

The repository is already public, so these apply now.

- [x] **Dependencies**: `npm audit` clean (2026-12-02).
- [x] **License.** MIT.
- [x] **README rewrite.** Leads with the plans you already have; covers
      Rules, check-ins, Usage (cached input on its own) and how agent text
      is kept as data; lists what is still missing.
- [x] **Remove the old demo path.** `demo-run.ts` (1,082 lines), its test,
      the `/api/workspace`, `/api/demo-runs`, `/api/simulated-runs` and
      `/api/runs` routes, and their contracts are gone; nothing used them.
- [x] **Remove the old run engine.** Run events, run projections, the
      runtime executor, the run event store, the simulated adapter and their
      tests: 2,700 lines. The project reducer keeps its two error classes in
      `packages/domain/src/errors.ts`. The database migrations stay, so old
      data folders still open.
- [x] **Docs**: setup is in the README; `docs/` holds MCP and architecture.
      The build briefs, specs, audits and handoffs (7,400 lines) moved to
      `docs/archive/`.
- [ ] **GitHub settings**: description, topics, secret scanning, push
      protection and Dependabot. All are empty or off.
- [x] **SECURITY.md and CONTRIBUTING.md**, short. Reporting goes through
      GitHub's private vulnerability reporting, which still has to be
      switched on in the repository settings.

## 5. Release

- [ ] One browser end-to-end test in CI: plan, approve, run, review, undo.
- [ ] CI on macOS as well as Linux.
- [ ] Screenshots and a 60-second demo in the README.
- [ ] Someone else follows the README with no help. Fix what stops them.
- [ ] Tag v0.1.0.

## After v0.1

Worktree per agent (real parallel work in one folder), sending the browser
only what changed, project budgets and cache-aware prices, triage and model
fit, npm package, desktop app.
