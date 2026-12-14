# Security

## Reporting a problem

Please report security problems privately: on this repository's
**Security** tab, choose **Report a vulnerability**. Don't open a public
issue for them. Say what you found, how to reproduce it, and what it lets
someone do. You'll get an answer within a week.

## What Harness protects

Harness runs only on your own computer. The things it is built to keep
safe, and that are worth reporting if they fail:

- **The local server.** It listens on `127.0.0.1` only and needs a session
  token made at each launch. Another website, or another user on the same
  computer, should not be able to reach it.
- **Your folders.** Folders can be attached only under your home folder
  (or `HARNESS_FOLDER_ROOT`), and agents ask before they change files or
  run commands that change something.
- **Your sign-ins.** Harness never sees your Claude or ChatGPT password.
  Keys you enter for an open model are saved in `.env.local` and never
  shown back.
- **Agent text.** One agent's words reach another only as marked notes,
  never as instructions (`packages/contracts/src/untrusted.ts`). A way to
  make an agent follow text another agent or a file planted is a bug.

How these fit together is in [docs/architecture.md](docs/architecture.md).

## Out of scope

- What an agent does with permission you gave it. Approving a command
  runs it.
- Outside tools used through MCP (Claude Code, Codex, Cursor) follow their
  own permission settings; Harness cannot stop them from running
  something.
- Anyone who can already run code as you on your computer.
