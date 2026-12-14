# Contributing

Thanks for helping. Small, focused changes are easiest to review.

## Set up

You need Node.js 22.12 or newer.

```bash
npm install
npm run dev      # the app with hot reload at http://127.0.0.1:5173
```

Pick **Practice agents** in the setup panel to try changes without
spending anything on a model.

## Before you open a pull request

```bash
npm run verify   # format, lint, types, tests, build
```

It must pass; CI runs the same command. Add or update a test for what you
changed. Tests use practice agents, never a real model.

## How the code is organized

[docs/architecture.md](docs/architecture.md) explains the pieces. Two rules
matter most:

- **Every change is an event.** Add a command and an event in
  `packages/contracts`, handle the event in the reducer in
  `packages/domain`, and let the page read the rebuilt project. Don't
  store state anywhere else.
- **Done needs evidence.** A task finishes on recorded files and checks,
  never on what an agent says.

## Writing in the interface

Plain words, sentence case, active voice. Name things by what people see
and control ("Undo", "Usage"), not by how they are built. Errors say what
happened and what to do next.

## License

By contributing you agree your work is released under the
[MIT License](LICENSE).
