# Claude Hub

A local browser dashboard for every Claude Code session running on one machine. It shows which sessions are live, groups them by project, flags the ones waiting on you, and tracks token usage. Phase 2 adds two phone-facing features: approving a session's actions remotely, and handing work off between paired sessions.

The hub never calls a model. It reads Claude Code's session transcripts off disk and serves a dashboard — the actual work stays in your own interactive sessions.

## What it does

- A live board of every session, marked running, idle, or waiting on input, updated over a WebSocket.
- Projects: sessions group by working directory, with manual overrides.
- A "Needs You" queue. When a session goes idle on a question or a permission prompt, it surfaces here with a badge, a sound, and a phone push.
- Usage rollups per session, project, and day, persisted in SQLite so a restart keeps the history.
- A nightly JSON backup of the derived state.

## Phase 2

- Remote Approval Gateway. A Claude Code `PreToolUse` hook routes a session's consequential tool calls (writing a file, `git commit`, deleting something) to the hub, which pushes them to your phone. You tap Allow or Deny and the session continues. It is opt-in per session through an environment variable and fails open: if the hub is down or no decision arrives, the session falls back to the normal terminal prompt.
- Relay Mode. For a paired set of sessions — say, one writing code and one reviewing it — the hub detects a finished turn, composes the handoff text, and puts it one click from your clipboard. The paste itself stays a keystroke at the PC.

## Security model

- Binds to localhost and one trusted interface only, never `0.0.0.0`.
- Every HTTP route and the WebSocket handshake require a bearer token, generated on first run and stored locally (the `data/` directory is gitignored).
- Phone pushes carry only a session title and a reason, never command text or transcript content.
- Read-only everywhere outside its own `data/` directory. The approval hook is a separate local script that only makes a localhost HTTP call.

## Stack

One Node process: a TypeScript server on better-sqlite3 (WAL) and a React frontend built with Vite. Phone notifications go through ntfy. No model calls and no Agent SDK — every token stays on your own subscription in your own sessions.

## Running it

1. `npm install` in the repo root and in `web/`.
2. `npm run build` in `web/` to build the frontend.
3. `npm start`. The console prints the bind URLs and the access token.
4. Open the printed URL and paste the token once per device.

Set the bind interface to one you trust. There is no TLS layer because it is meant to run behind localhost or an encrypted overlay network, not on an open port.
