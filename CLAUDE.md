# CLAUDE.md — Daero's Quiz

Context for AI agents working in this repo. Keep this file short; link out for detail.

## What this is

A realtime, server-hosted quiz game. Registered **hosts** author quizzes and run
live games; **players** join with a name + 6-digit PIN (no account) and answer
against the clock. An **admin** can see and change everything. Target ≥ 50
players per game. Full design, roadmap and risks: [`PLAN.md`](./PLAN.md).

This game is hosted on the shared domain **elnuevos.es** under the URL path
**`/daerosquiz`**, as its own Node process on port **3002**, pm2 name
**`daerosquiz`**. The domain-level Caddyfile and the dashboard card live in the
ElNuevos repo.

## Layout

- `shared/` — types shared by client and server (`protocol.ts` = socket events + `PROTOCOL_VERSION`). Change here first.
- `server/` — Express + Socket.IO. `src/app.ts` builds the server (BASE_PATH contract), `src/index.ts` listens + handles shutdown, `src/smoke.test.ts` checks the platform contract.
- `client/` — Vite + React. `src/App.tsx` (shell + landing), `src/i18n.ts` (EN/ES), `src/socket.ts`.
- `deploy/` — `setup.sh` (first-time, run as the deploy user), `redeploy.sh` (webhook; waits while games are live), `Caddyfile` (route snippet).

## Commands

```bash
npm install
npm run dev:server   # :3002
npm run dev:client   # :5175
npm run typecheck
npm run test         # server tests (platform-contract smoke test for now)
npm run build
```

Always run `npm run typecheck` and `npm run test` after changes.

## Conventions that matter (don't break these)

- **Server-authoritative.** Clients send intents; scoring, timing and state live on the server. The server owns the clock — clients never report their own response time.
- **Redaction.** Which option is correct must never reach a player before the REVEAL phase.
- **Bump `PROTOCOL_VERSION`** in `shared/protocol.ts` whenever a socket event changes shape; stale tabs are told to reload.
- **Persistent data lives in `DATA_DIR`** (default `~/.local/share/daerosquiz`), never in the repo — the webhook deploys with `git reset --hard`.
- **Restart safety.** `/health` reports `liveGames`; `deploy/redeploy.sh` waits on it. Keep that field accurate.
- **Shared header UX.** The top bar (`Shell` in `client/src/App.tsx`) is a flow flex row — 🏠 home link (`href="/"`) + title on the left, language switch on the right. Don't absolutely-position controls.
- **Cookies** (from phase 1) are scoped `Path=/daerosquiz` so they never collide with other games on the domain.

## THE PLATFORM CONTRACT (mandatory — do not break)

This domain hosts multiple games, one per URL path, driven by one env var
**`BASE_PATH`** (here **`/daerosquiz`**). Never hard-code the prefix or port in
app code. `PORT` (**3002**) is the only other per-game variable.

**Server must:** normalize `BASE` from `process.env.BASE_PATH`; serve static
files, `/health`, the API and the SPA fallback under `BASE`; set the Socket.IO
`path` to `` `${BASE}/socket.io` ``; redirect the bare prefix to its
trailing-slash form; listen on `process.env.PORT`.

**Client must:** set Vite `base` from `BASE_PATH`; derive the socket path from
`import.meta.env.BASE_URL`; connect same-origin in production.

**Verify before claiming done** (production build with `BASE_PATH=/daerosquiz`):
- `client/dist/index.html` asset URLs start with `/daerosquiz/assets/`.
- `/daerosquiz/socket.io` appears in the built JS.
- `npm run test` passes (health under the prefix, `/` is 404, socket on `/daerosquiz/socket.io`).
