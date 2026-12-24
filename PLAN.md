# Daero's Quiz — Build Plan

A realtime, server-hosted quiz game for **elnuevos.es**. Registered **hosts**
author quizzes and open live games; **players** join from their phones with just
a name and a game PIN, answer against the clock, and compete for the top of the
leaderboard. Target: **≥ 50 simultaneous players per game** (we design and
load-test for 200 so 50 has comfortable headroom).

This is the second realtime game on the platform. It follows the Impostor repo's
`PLATFORM.md` contract and layout, but it differs in one important way:
**it needs persistence** (accounts and quizzes), so it is the first game with a
database.

---

## 0. Platform slot

| Property      | Value          | Notes                                                       |
| ------------- | -------------- | ----------------------------------------------------------- |
| URL path      | `/daerosquiz`  | No apostrophe in URLs; display name is "Daero's Quiz"       |
| Port          | `3002`         | Must be free in ElNuevos' `pages.json`                       |
| pm2 name      | `daerosquiz`   |                                                             |
| Data dir      | `~/.local/share/daerosquiz/` | SQLite DB, backups, media. **Outside the repo** — the webhook runs `git reset --hard` |

Integration touch-points (done in phase 7, card can go in as `soon` earlier):

- One entry in `pages.json`, in the ElNuevos repo: the route, the auto-deploy
  (`deploy/redeploy.sh`) and the dashboard card all come from it.

---

## 1. Stack

Same as Impostor wherever possible, so the two repos feel like siblings.

| Layer        | Choice                                     | Why                                                                 |
| ------------ | ------------------------------------------ | ------------------------------------------------------------------- |
| Language     | TypeScript everywhere (`shared/` `server/` `client/` workspaces) | One source of truth for protocol + question schemas |
| Realtime     | Socket.IO                                  | Rooms, reconnection, acks — same as Impostor                        |
| HTTP         | Express                                    | REST API for auth + authoring; static client; health                |
| Validation   | **zod**, schemas in `shared/`              | Same schema validates the editor form, the REST body, and the DB payload |
| Database     | **SQLite** via `better-sqlite3`            | Single file, zero ops, synchronous & fast, trivially backed up. Plenty for this scale |
| Migrations   | Plain numbered `.sql` files + a tiny runner | No ORM lock-in; easy to read                                        |
| Passwords    | Node's built-in `crypto.scrypt`            | No extra native dependency                                          |
| Client       | Vite + React + **React Router**            | Unlike Impostor, this has real pages (editor, admin, presenter)     |
| Runtime      | **Node 22 or 24 LTS**                      | Node 20 (what Impostor's `setup.sh` installs) went EOL April 2026   |

**Why REST *and* sockets?** Authoring is ordinary CRUD — request/response, cacheable,
easy to test — so it goes over REST. Only the **live game** uses Socket.IO. That
keeps the realtime surface small and the editor simple.

```
┌──────────────────────── Node process :3002 (pm2 "daerosquiz") ────────────────────────┐
│  Express  ── /daerosquiz/            static SPA (player, host, editor, admin)           │
│           ── /daerosquiz/api/*       REST: auth, quizzes, users (admin), reports        │
│           ── /daerosquiz/health      { ok, liveGames, players }                         │
│  Socket.IO── /daerosquiz/socket.io   live games only                                    │
│                                                                                          │
│  GameManager (in memory: Map<pin, LiveGame>) ──checkpoint──►  SQLite (~/.local/share)   │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Roles & authentication

| Role       | How they get in                         | Can do                                                        |
| ---------- | --------------------------------------- | ------------------------------------------------------------- |
| **Player** | Name + PIN. No account.                 | Join an open game, answer, see own score/rank                 |
| **Host**   | Email + password sign-up, then log in   | CRUD **own** quizzes, open/run games, view own game reports   |
| **Admin**  | Bootstrapped from the CLI (`npm run create-admin`) | Everything: all users (approve, disable, reset password, change role), all quizzes, all games, kill a live game |

Design points:

- **Sessions:** random 32-byte token in an `httpOnly; Secure; SameSite=Lax`
  cookie named `dq_sid`, **`Path=/daerosquiz`** so it never collides with other
  games on the domain. Store only a SHA-256 of the token in the `sessions` table.
  Sliding 30-day expiry.
- **Socket auth:** the Socket.IO handshake carries the same cookie (same origin);
  the server resolves it to a user once at connect. Host-only events check
  `socket.data.user` **and** that the user owns the game (or is admin).
- **CSRF:** SameSite=Lax + the API only accepts `application/json` bodies
  (image uploads: a raw `image/*` body) + a custom `X-DQ` header on mutations.
  No forms posting cross-site.
- **Sign-up policy (decided):** anyone can sign up; the account starts
  `pending` and can't log in until an admin approves it. (Open / invite-code
  policies can be added later as an `app_settings` toggle.)
- **Password reset (decided):** admin-reset only — no SMTP. The admin sets a
  temporary password and shares it; the user must change it on next login.
  Email-based reset is a later add-on.
- **Rate limits:** login/sign-up per IP and per email (in-memory token bucket is
  enough on one process). Join-game per IP (stops bot floods into a lobby).
- **Admin bootstrap:** `npm run create-admin -- --email x` prompts for a password
  on the VPS. No default credentials ever ship in the repo.

---

## 3. Data model (SQLite)

```sql
users        (id, email UNIQUE, display_name, password_hash, role 'admin'|'host',
              status 'pending'|'active'|'disabled', must_change_pw, created_at, last_login_at)
sessions     (token_hash PK, user_id, expires_at, created_at, user_agent)

quizzes      (id, owner_id, title, description, language 'en'|'es', settings_json,
              visibility DEFAULT 'public', created_at, updated_at, deleted_at)
questions    (id, quiz_id, position, type, schema_version, payload_json,
              time_limit_sec, points, created_at, updated_at)
media        (id, owner_id, path, mime, bytes, width, height, created_at)       -- MVP

games        (id, quiz_id, host_id, pin, quiz_snapshot_json, settings_json,
              started_at, ended_at, player_count)
game_players (game_id, player_key, name, final_score, final_rank)
game_answers (game_id, question_index, player_key, answer_json, correct, points, response_ms)
live_checkpoints (game_id PK, snapshot_json, updated_at)
app_settings (key PK, value_json)                                              -- signup policy etc.
audit_log    (id, actor_id, action, target_type, target_id, detail_json, at)   -- admin actions
```

Key decisions:

- **Questions are a discriminated union stored as JSON** (`type` + `payload_json`
  + `schema_version`). Adding a question type never needs a migration — only a
  new zod schema and a version bump if the shape changes (with an upgrader
  function per version). This is the main extensibility lever (§5).
- **A game snapshots the quiz** at start (`quiz_snapshot_json`). Editing or
  deleting a quiz never corrupts a running game or past reports.
- **Soft delete** quizzes (`deleted_at`) so admin can restore.
- **Library:** public quizzes are visible to every host, who can play or
  duplicate them (only the owner or admin can edit). Since phase 14 a quiz can
  be private (the `visibility` column that existed from day one): only the
  owner and admins see it.
- **Media (decided: in MVP):** images on questions *and* on answer options.
  Files live in `~/.local/share/daerosquiz/media/` under random names; the
  `media` row tracks owner and size for quotas. The **browser resizes before
  upload** (canvas → max 1600 px, WebP/JPEG) so the server needs no native image
  library; the server checks magic bytes, size and type (jpg/png/webp/gif only,
  no SVG) and serves with `nosniff`.
- **Answers are buffered in memory** and flushed in one transaction at each
  reveal — never one synchronous write per answer.

---

## 4. Questions & scoring

### MVP question types

| `type`        | Player UI                         | Correctness                                      |
| ------------- | --------------------------------- | ------------------------------------------------ |
| `true_false`  | Two big buttons                   | One correct                                      |
| `single`      | 2–6 option tiles                  | Exactly one correct                              |
| `multi`       | 2–6 toggle tiles + **Submit**     | ≥1 correct; scored all-or-nothing or partial     |

Common fields on every question: `prompt`, optional `image`, `timeLimitSec`
(5–240), `points` (0, or 100–2000; 0 = unscored/warm-up), `speedBonus` on/off,
optional `explanation` shown at reveal. Each option has `text` and/or `image`
(at least one; both allowed — e.g. a photo with a caption) plus `correct`.
`true_false` options are fixed labels but the question can still carry an image.
Option tiles with images render as a 2×2 grid on phones; the presenter shows
them larger.
Option order can be **shuffled per player** (stops copying the neighbour's screen;
the tile colour/shape follows the option, not the position).

### Scoring formula

Let `P` = question points, `T` = time limit, `t` = the player's response time,
`w` = speed weight (quiz setting, default **0.5**).

```
fraction  = 1 (correct) | 0 (wrong) | partial (multi, see below)
speedMult = speedBonus ? 1 - w * clamp(t / T, 0, 1) : 1
points    = round(P * fraction * speedMult) + streakBonus
```

- With `w = 0.5`, an instant correct answer gets 100% of `P`, a last-second one 50%.
  `w = 0` disables speed entirely; `w = 1` makes speed everything.
- **Multi partial credit:** `fraction = max(0, (correctPicked − wrongPicked) / totalCorrect)`.
  Author picks `all_or_nothing` (default) or `partial` per question.
- **Streak bonus** (quiz setting, off by default): `+10% of P` per consecutive
  correct answer, capped at `+50%`.
- **Tie-break** on the final board: lower total response time wins.
- The scoring function lives in `shared/` as a **pure function** with unit tests,
  so the editor can preview "what would a 3-second answer score?"

### Timing and fairness

Speed scoring is only fair if time is measured fairly. Rules:

1. **Read phase:** the question text is shown for a short intro (default 3 s,
   configurable) *before* options unlock. Reading speed isn't measured.
2. **The server owns the clock.** At unlock, the server records `openedAt` and
   sends `closesAt`. Clients only render a countdown.
3. `t = receivedAt − openedAt − latencyComp`, where `latencyComp` = half the
   player's rolling median RTT (measured by a 5 s app-level ping), **capped at
   250 ms**. Clients never report their own time.
4. Answers arriving after `closesAt + 300 ms` grace are rejected.
5. **First answer is final** (no changing). Simplest and fairest with speed
   scoring. `multi` commits on Submit.
6. The question closes early when every connected player has answered.

---

## 5. Extensibility architecture

The design goal: **adding a question type, a game mode, or a power-up touches
one folder, not the engine.**

### Question-type registry

Each type is a module implementing one interface, split across shared/server/client:

```ts
// shared/questionTypes/<type>/index.ts
interface QuestionTypeDef<Payload, Answer> {
  type: string;
  schemaVersion: number;
  payloadSchema: ZodType<Payload>;         // authoring + DB validation
  answerSchema: ZodType<Answer>;           // what a player may send
  upgrade?(old: unknown, fromVersion: number): Payload;
  publicView(p: Payload, seed: number): unknown;   // redacted: NO correctness
  grade(p: Payload, a: Answer): { fraction: number }; // pure, unit-tested
  revealView(p: Payload, tally: Tally): unknown;    // correct answer + distribution
}

// client/src/questionTypes/<type>/
//   Editor.tsx      — authoring form
//   PlayerInput.tsx — what the phone shows
//   Presenter.tsx   — what the big screen shows (+ reveal chart)
```

The engine only calls these methods; it never switches on `type`. A new type is
"write one module + register it".

### Game-mode hooks

The live engine exposes a small pipeline so modes and modifiers plug in:

```ts
interface GameModeDef {
  id: 'classic' | 'teams' | 'survival' | ...;
  onJoin?(game, player): void;
  scoreModifiers?: ScoreModifier[];        // e.g. streak, double-points, wager
  afterReveal?(game): void;                // e.g. eliminate in survival
  leaderboard(game): LeaderboardView;      // e.g. team totals
}
type ScoreModifier = (ctx: ScoreCtx, points: number) => number;
```

Classic mode = no hooks. Streak bonus is the first `ScoreModifier`; power-ups and
wagers later become more modifiers.

### Protocol versioning

`shared/protocol.ts` exports `PROTOCOL_VERSION`. The client sends it on connect;
a mismatch (stale tab after a deploy) gets "please reload" instead of weird bugs.

---

## 6. Live game engine

### Lifecycle

```
            hostOpen(quizId)
                  │
               LOBBY ── players join with name + PIN; host sees list, can kick
                  │ hostStart
     ┌──────► INTRO (question text, options hidden, ~3 s)
     │            │ auto
     │          OPEN (options live, timer running; ends at timeout or all answered)
     │            │ auto
     │         REVEAL (correct answer, distribution chart, each player's +points)
     │            │ hostNext (or auto after N s in auto-advance mode)
     │       LEADERBOARD (top 5 on screen; each phone shows own rank & gap to next)
     └────────────┘ hostNext, while questions remain
                  │ last question
               PODIUM (top 3 reveal) → ENDED (results persisted, PIN released)
```

Plus a `paused` flag the host can toggle at any phase, and `hostSkip` / `hostEnd`.

- **PIN:** 6 random digits, unique among live games, reserved until the game ends.
  Join link + **QR code** on the presenter screen: `elnuevos.es/daerosquiz/?pin=123456`
  (mirrors Impostor's `?room=CODE` invites).
- **Host ≠ server.** The game runs on the server; the host's device is just a
  remote control. If it disconnects, the game **auto-pauses at the next phase
  boundary** (or keeps going in auto-advance mode). The host can resume from any
  device they're logged into.
- **Presenter vs control:** the host can open the **presenter view** (big screen
  /projector, read-only, shows question + chart + leaderboard) and the **control
  view** (phone: next/pause/skip, answer counter, player list) on separate devices.
  Both are authenticated host sockets.
- **Players:** `clientId` in localStorage (like Impostor). On reconnect they keep
  their score and, if they already answered the current question, their answer.
  Names are trimmed, length-capped, de-duplicated within the game (`Ana`, `Ana 2`),
  and host-kickable/renameable.
- **Late join:** allowed by default (starts at 0 points); host setting to lock
  the lobby once started.

### Messaging budget (why 50+ is safe)

Impostor broadcasts a full per-player view on every state change. That's fine for
10 players, **not** for 50 players answering within 2 seconds (50 answers × 50
personal views = 2 500 emits). Daero's Quiz uses three channels instead:

| Event                    | To                    | When                                      |
| ------------------------ | --------------------- | ----------------------------------------- |
| `game:state`             | room broadcast (1 emit) | Phase changes only. Identical for all players, already redacted |
| `game:you`               | each player           | Join/rejoin, after reveal (own points, rank, streak) |
| `answer:ack`             | that player           | On answer ("locked in")                   |
| `host:tally`             | host sockets          | Answer count + per-option counts, **throttled to 4 Hz** |

Per question with 50 players ≈ 1 + 50 acks + 50 personal + ~40 tallies ≈ 150
small messages. Per-option tallies are shown to the host only, never to players
while the question is open.

### Restart safety (important — this platform auto-deploys)

A `git push` triggers the webhook → `redeploy.sh` → pm2 restart. Without care,
**pushing a fix would kill every live quiz.** Three layers:

1. **Checkpoint:** on every phase transition, write the live game snapshot to
   `live_checkpoints` (one row upsert, tiny). On boot, restore games updated in the
   last 2 h into `paused`; players auto-reconnect via Socket.IO + `clientId`.
2. **Graceful shutdown:** on `SIGINT`/`SIGTERM`, checkpoint all games, emit
   "server updating, hang on" to everyone, then exit.
3. **Deploy gate:** `redeploy.sh` polls `/health` and waits (up to ~10 min,
   inside the webhook's 15-min run timeout) while `liveGames > 0`; `FORCE=1`
   skips the wait.

---

## 7. Authoring (host UI)

- **My quizzes** list: create, duplicate, delete, search; last-played date.
- **Library:** every host's quizzes, searchable; play or duplicate-to-mine.
- **Editor:** left rail of question cards (drag to reorder), main pane edits the
  selected question with the type's `Editor.tsx`. Autosave (debounced PUT) with a
  "saved" indicator; validation errors inline from the shared zod schema.
- **Quiz settings:** language, speed weight, streak bonus, read-phase length,
  auto-advance, shuffle options, lock lobby on start, show leaderboard every N
  questions.
- **Preview:** play the quiz alone in a phone-sized frame; shows the score a given
  response time would earn.
- **Import/export JSON** in the MVP (cheap, and doubles as backup + the format
  for CSV/AI import later).
- **Reports:** per past game — final board, per-question % correct and average
  time, hardest question, CSV export.

## 8. Admin UI

- Users: list/search, approve pending, disable, reset password, promote/demote.
- Quizzes: all quizzes across users, view/edit/restore, transfer ownership.
- Live games: list with player counts, peek at presenter view, end game.
- Settings: sign-up policy, invite codes, max players per game, max games per host.
- Every admin mutation writes an `audit_log` row.

---

## 9. Project structure

```
DaerosQuiz/
├─ shared/
│  ├─ protocol.ts            # socket events + PROTOCOL_VERSION
│  ├─ api.ts                 # REST request/response types
│  ├─ schemas/               # zod: user, quiz, settings
│  ├─ scoring.ts             # pure scoring + modifiers (+ tests)
│  └─ questionTypes/         # registry + true_false/ single/ multi/
├─ server/src/
│  ├─ index.ts               # BASE_PATH contract, Express + Socket.IO wiring
│  ├─ db/                    # connection, migrations/*.sql, repositories
│  ├─ auth/                  # scrypt, sessions, middleware, rate limit
│  ├─ api/                   # auth.ts, quizzes.ts, games.ts, admin.ts
│  └─ live/                  # GameManager, state machine, timing, views (redaction), checkpoint
├─ client/src/
│  ├─ socket.ts api.ts i18n.ts
│  ├─ pages/                 # Join, Play, Login, Signup, MyQuizzes, Editor,
│  │                         # HostControl, Presenter, Reports, Admin/*
│  └─ questionTypes/         # Editor / PlayerInput / Presenter per type
├─ scripts/
│  ├─ create-admin.ts
│  └─ loadtest.ts            # N socket.io-client bots join + answer randomly
└─ deploy/
   ├─ setup.sh               # first-time: Node, build, data dir, pm2
   ├─ redeploy.sh            # webhook: install, migrate, build, wait-for-idle, restart
   └─ backup.sh              # nightly sqlite3 .backup, keep 14 days (cron, deploy user)
```

Conventions carried over from Impostor: server-authoritative; every outbound
payload goes through a redaction view (**correctness never leaves the server
before REVEAL**); shared header bar (🏠 home link → `/`, title, language switch,
Leave); EN/ES i18n auto-detected.

---

## 10. Roadmap

Each phase ends with something deployable. Deploy early — phase 0 goes live
behind a `soon` card so the platform plumbing is proven before features pile up.

| # | Phase | Done when |
|---|-------|-----------|
| 0 ✅ | **Scaffold** — workspaces, BASE_PATH contract, `/health`, socket hello, `setup.sh`/`redeploy.sh`, Caddy route, webhook entry, dashboard card (`soon`) | `curl elnuevos.es/daerosquiz/health` ok; a push redeploys it |
| 1 ✅ | **DB + auth** — migrations runner, users/sessions, sign-up/login/logout, `create-admin`, roles middleware, rate limits, minimal admin user page, `npm run backup` | Admin can log in; pending host can be approved |
| 2 ✅ | **Authoring** — question-type registry with the 3 MVP types, quiz CRUD API, image upload (question + options), editor UI, library, JSON import/export | Host builds and saves a 10-question quiz with images |
| 3 ✅ | **Live engine** — GameManager, PIN, lifecycle state machine, server timing, scoring, redaction, reconnection; unit tests for scoring + state machine | Full game playable in two browser tabs |
| 4 ✅ | **Game UIs** — player phone UI, host control, presenter view (big screen, keyboard control), join QR code, synthesised sounds + lobby music, animations (staged podium, confetti, leaderboard movement), i18n | Playtest with real phones (still to do on a real network) |
| 5 ✅ | **Hardening** — load test 200 bots (`npm run loadtest`), checkpoint/restore (`live_checkpoints`), graceful shutdown (`srv:restarting`), deploy gate, nightly backups (cron from `redeploy.sh`), protocol version check (live pages auto-reload) | 200 bots, p95 answer-ack < 150 ms (locally: 3 ms with all 200 answering within 0.5 s); restart mid-game recovers (killed process: checked in the browser; graceful restart: `restart.test.ts`) |
| 6 ✅ | **Admin + reports** — admin pages, audit log, game reports + CSV | Admin can manage everything from the UI (users, quizzes incl. restore/transfer, live games, sign-up policy + limits, audit log; reports with per-question stats and CSV: `admin.test.ts`, checked in the browser) |
| 7 🟡 | **Launch** — card to `live`, PLATFORM.md registry, CLAUDE.md for the repo; launch mitigations: player-name blocklist, host rename, privacy page + notes, account self-delete, player names forgotten after N days (setting) | Built and tested (`launch.test.ts`, checked in the browser); still to do: a real event with 50 players |
| 8 ✅ | **Flames, comeback, reactions** — streak flames, comeback bonus (setting), emoji reactions on phones + presenter (§14) | Reactions batched at 2 Hz; comeback set frozen at question start; `fun.test.ts`, checked in the browser with 6 bots + a phone |
| 9 ✅ | **Awards** — end-of-game awards, personal card on every phone, admin Awards page (rename, image, on/off) (§14) | Presenter cycles awards after the podium; reports show them; `awards.test.ts`, checked in the browser with 5 bots + a phone |
| 10 ✅ | **Wager questions** — per-question flag, `wager` phase, bet modifier (§14) | Bets survive a restart; won/lost bets in reports; `wager.test.ts`, checked in the browser with 5 bots + a phone |
| 11 ✅ | **Registry refactor + Closest number + Order it** (§14) | Old types unchanged (all earlier tests pass); new types playable on phones: `types.test.ts`, checked in the browser with 3 phones + presenter + report |
| 12 ✅ | **Match pairs + Pin on image** (§14) | Playable on phones; pin heat map on the presenter: `matchPin.test.ts`, checked in the browser with 14 bots + 3 phones + presenter + report |
| 13 ✅ | **Picture reveal** — a setting on any question with a picture: pixelated, zoomed in, blocked out, blurred, spotlight, shuffled tiles (§13) | Phones never get the picture before the reveal; same frame on every screen, follows pause and restart: `reveal.test.ts`, checked in the browser (editor preview + presenter + host + phone) |
| 15 🧪 | **Coin catch** — first mini game, played on phones, replayed by the server (§14) | `catch.test.ts`, checked in the browser |
| 16 🟡 | **Physical controllers** — seats, keyboard simulator, USB master (Web Serial), firmware (§14) | Web side + firmware built and tested; real boards next |
| 17 🧪 | **Party types** — Stop the clock, Cash out, Odd one out, Echo, Buzz in (judged or options) (§14) | `party.test.ts`; checked in the browser with a phone + 2 simulated seats; previews until released |
| 18+ | Other ideas from §13 | — |

---

## 11. Risks & mitigations

| Risk | Impact | Mitigation |
|------|--------|-----------|
| **Auto-deploy restarts kill live games** | High — a push mid-event ends the quiz for everyone | Checkpoint + graceful shutdown + deploy gate (§6) |
| **Answer storm** (50+ answers in ~1 s) causes broadcast amplification | Lag, unfair speed scores | Delta channels, host tally throttled, no per-answer DB writes (§6); load test in phase 5 |
| **Unfair speed scoring** from latency / slow phones | Players feel cheated | Server clock, read phase, capped RTT compensation, "first answer final" (§4) |
| **Answer leakage** (devtools reveal correct option) | Cheating | `publicView` redaction; correctness only in REVEAL payload; tests asserting no `correct` field in OPEN state |
| **Data loss** — first stateful game on the box | Hosts lose quizzes | DB outside repo, nightly `.backup` with rotation, JSON export; document restore |
| **Native module install** (`better-sqlite3`) breaks under `redeploy.sh`'s clean `npm install` | Failed deploy | Use a Node LTS with prebuilt binaries; verify once on the VPS; `build-essential` as fallback; avoid other native deps (scrypt is built in) |
| **Node 20 is EOL** | Security patches stop | Install Node 22/24 LTS; Impostor's `setup.sh` should move too |
| **Account security** — credential stuffing, weak admin | Takeover of every quiz | scrypt, rate limits, admin created on CLI only, httpOnly path-scoped cookie, audit log |
| **Sign-up spam / abuse** of an open sign-up | Junk accounts, offensive public quizzes | Pending-approval default; quizzes private by default; per-host limits |
| **Offensive player names** on a projector | Embarrassing at events | Length cap, basic blocklist, host kick/rename, optional "names need approval" |
| **Lobby flooding** by bots/joins | Game unusable | Per-IP join rate limit, max players per game, lobby lock |
| **Venue Wi-Fi / mobile sleep** drops sockets | Missed questions | Socket.IO reconnection + clientId rejoin restores state; answers accepted on reconnect within the window |
| **Shared VPS resources** with Impostor | One game slows the other | Separate pm2 processes; memory cap on pm2 (`max_memory_restart`); watch `/health` |
| **GDPR** — storing host emails & player names (Spain) | Legal exposure | Privacy note on sign-up, account self-delete, purge game player names after N days (setting) |
| **Media uploads** (MVP): disk fill, malicious files, slow loads on venue Wi-Fi | Outage / XSS / laggy questions | Per-host quotas, client-side resize, magic-byte allow-list jpg/png/webp/gif (no SVG), random filenames, `nosniff`, long cache headers; **preload the next question's images during LEADERBOARD** so they don't eat answer time |
| **Everything public** in the library | A host's quiz is copied or seen before an event | Private quizzes (phase 14) |
| **Scope creep** — the feature list in §13 is long | Never ships | Phases 0–7 are the MVP; everything else waits behind the registry/hook interfaces |

### Settled decisions (2026-11-01)

1. **Sign-up:** open sign-up, accounts need admin approval.
2. **Password reset:** admin-reset only; no SMTP for now.
3. **Images:** in the MVP, on questions and on answer options (text and/or image per option).
4. **Answer changing:** first answer is final.
5. **Library:** quizzes are public to all hosts by default; a private flag came in phase 14.

---

## 12. Testing strategy

- **Unit (server/shared):** scoring for each type and modifier; state-machine
  transitions; redaction (no `correct` in any player payload before REVEAL);
  question-schema upgrade functions.
- **API tests:** auth flows, ownership checks (host A can't touch host B's quiz),
  admin overrides.
- **Load test** (`scripts/loadtest.ts`): N bots join, answer with random delay,
  measure ack latency and server CPU/RAM. Run at 50, 100, 200.
- **Chaos:** kill the process mid-question → restore from checkpoint; drop a
  player's network → rejoin keeps score.

---

## 13. Ideas to expand it

### More question types (each = one registry module)

- **Type the answer** — free text with accepted answers; normalize case, accents
  and whitespace (big deal in Spanish: "corazon" = "corazón"), optional fuzzy
  match (Levenshtein ≤ 1–2).
- **Closest number** — slider or numeric input; points scale with distance from
  the true value (great for "how many…?" / "what year…?") → phase 11 (§14).
- **Order it** — put items in sequence; partial credit per correct position → phase 11 (§14).
- **Match pairs** — connect left column to right column → done in phase 12 (§14).
- **Pin on image** — tap a map/photo; points by distance to the target → done in phase 12 (§14).
- **Picture reveal** — "who/where is this?": the picture starts hidden and clears up
  while players answer → done in phase 13 (below). A setting, not a type, so it
  works with single choice, closest number ("what year?") and the rest.
- **Poll / opinion** — no correct answer, no points; shows live results or a
  word cloud. Great icebreakers.
- **Majority wins** — points for picking what most players picked (pure social fun).
- **Audio / video clip** — "name that tune" with start/end times on a clip.
- **Player-sourced questions** — in the lobby, players answer prompts about
  themselves ("most likely to…", "who wrote this fact?"); the game generates
  questions from them. Very ElNuevos — echoes Impostor's player-supplied words.

### Game modes (hooks)

- **Teams** — auto-balance or pick a team on join; team score = average (so team
  size doesn't decide the winner).
- **Survival / elimination** — wrong answer eliminates; last one standing.
- **Lightning round** — a block of 5-second questions with double points.
- **Self-paced / homework** — quiz stays open for a period; players go at their
  own speed; leaderboard at the end. Reuses persistence.
- **Wager** — players bet part of their score on chosen questions → phase 10 (§14).

### Fun mechanics

- **Power-ups** (limited uses per game, as score modifiers): 50/50, double points,
  extra time, "shield" for streaks.
- **Golden question** — a hidden ×2 question revealed only after answering.
- **Streak flames** and comeback bonus for players in the bottom half → phase 8 (§14).
- **Emoji reactions** from phones float over the presenter screen between questions → phase 8 (§14).
- ~~**Podium animation**, sound effects and lobby music (presenter only, mutable).~~ Done in phase 4.
- **Personal end-of-game card**: "fastest answer", "longest streak", "most
  improved" → done in phase 9 (§14); shareable image still to do.
- **Spectator/TV mode** — anyone with the link watches the presenter view.

### Authoring & platform

- **AI question generation** — "give me 10 questions about the Roman Empire, in
  Spanish, medium difficulty" → drafts the host edits. Uses the Claude API
  server-side behind a per-host quota (cost + key management are the risks).
- **CSV / spreadsheet import**; import from the JSON format already in the MVP.
- **Question bank** — reuse questions across quizzes; tag and search.
- **Co-hosts** — share a quiz for editing with another host.
- **Public library** of quizzes with duplicate-to-mine.
- **Analytics across games** — which questions are consistently too hard/easy.
- **Shared ElNuevos accounts** — if more games ever need logins, lift auth into a
  small shared service; keep the session/role layer behind an interface now so
  that move is possible.

---

## 14. Expansion plan (phases 8–12)

Picked from §13 on 2026-11-01. They're ordered by event impact against effort and
risk. Phases 8–9 only touch the existing question types. Phases 10–12 need the
registry to grow past "pick option keys" first, so they come last. Push between
events only: each phase changes the protocol.

### Phase 8 — Flames, comeback, reactions

**Streak flames.** This is visual only, because `streak` is already tracked.
- Flame on the player's result screen at streak ≥ 3: 🔥 at 3, bigger at 5, colour change at 7.
- The streak sits next to each name on the leaderboard and presenter.
- `views.ts` adds `streak` to the leaderboard rows.

**Comeback bonus.** A quiz setting next to the streak bonus, off by default.
- **Who:** at question open, the engine freezes the set of players whose score is strictly below the median. From question 2 on, so nobody qualifies while everyone has 0.
- **What:** a correct answer earns +25% of `P` (the same ×fraction rule as streaks).
- **Phone:** shows a "comeback" badge while it applies.
- Freezing the set at open means the target doesn't move mid-question, and the set goes into the checkpoint.
- It stacks with the streak bonus, and it is the first real `ScoreModifier`.

**Emoji reactions.** On phones *and* the presenter, in the lobby, reveal, leaderboard and podium. Never while a question is open: no distraction and no extra load during the answer storm.
- **Palette:** a fixed set of 6 (😂 🔥 😮 👏 😭 💀). No free text, so nothing to moderate.
- **Host toggle:** on by default.
- **Rate limit:** one tap per player per 1 s; extra taps are dropped server-side.
- **Network:** the server never relays single taps. It adds them up and broadcasts **one batch every 500 ms** with counts only (e.g. `{ "😂": 12, "🔥": 3 }`), sent as `volatile` so bad Wi-Fi drops it instead of queueing it.
  - Cost: ≤ 2 small messages/s per socket. That's about 100 emits/s and ~5 KB/s for 50 players, against the 2 500 a naive relay would take.
  - Clients turn the counts into floating emojis, with a cap on how many are on screen.

### Phase 9 — End-of-game awards + personal card

**Engine.** A pure `server/src/live/awards.ts` with a catalog. Each award has an `id`, a default EN/ES name and description, a default emoji, a minimum number of answered questions, and `compute(game) → { playerId, value }[]`.
- Everything it needs is already in `LivePlayer.answers`.
- It runs once at the podium. The result goes into the checkpoint and into a new `games.awards_json` column, so reports show it too.

**Presenter.** After the podium, it cycles through up to 6 awards, one card each: image or emoji, name, winner, value.
- Picking rule: favour awards whose winner doesn't have one yet, so they spread around the room.
- Ties go to the faster player.

**Phone: the personal card.** Every player gets one, award or not:
- rank, score, accuracy;
- best streak;
- fastest correct answer;
- the awards they won.
- Later: "save as image" (canvas + Web Share).

**Admin: Awards page.**
- **Overrides:** an `award_overrides` table can turn each award on or off, rename it (EN/ES), change its description and give it an image (existing media upload). An award added in code shows up automatically with its defaults.
- **Negative awards:** any "negative" award can be switched off. A few (Wooden spoon, Ghost) are off by default.

**Award ideas.** ★ = the ones you asked for.

| Award (working name) | Goes to |
|---|---|
| ★ Speed demon | Lowest average response time (≥ half the questions answered) |
| ★ Best thinker | Highest average response time (same minimum) |
| ★ On fire | Longest correct streak |
| ★ Cold streak | Longest run of wrong or missed answers |
| Quick draw | The single fastest correct answer of the game |
| Buzzer beater | Most correct answers in the last 15% of the time |
| Comeback kid | Biggest climb from their lowest rank (from question 3 on) to the final rank |
| Perfectionist | Best accuracy (100% gets a special name) |
| Lone genius | Most correct answers on questions fewer than 25% of players got right |
| Herd mentality | Most often picked the most popular *wrong* answer |
| Trigger happy | Most wrong answers given in under 2 s |
| Metronome | Most consistent response times (lowest spread) |
| Rollercoaster | Most rank changes across the game |
| So close | Smallest gap to the player one place above, at the end |
| Late bloomer | Best score over the last third of the quiz |
| False start | Led early, finished outside the top 3 |
| Never gave up | Answered every question, finished in the bottom 3 |
| Ghost (off by default) | Most questions left unanswered while connected |
| Wooden spoon (off by default) | Last place |
| *Phase 10:* High roller / All in | Biggest wager won / went all in |
| *Phases 11–12:* Bullseye / Eagle eye | Most exact numbers / most often the closest pin |

### Phase 10 — Wager questions

**What it is.** A **per-question flag** (`wager: true`), so a host can mark question 5, 10 and 15. It isn't a game mode, so it works with any scored mode later (teams, lightning…). It's a `ScoreModifier`.

**New phase `wager`.** It comes before the intro of a flagged question and lasts 10 s. Players can see the question's points and an optional author-written **hint** (e.g. "History"), never the prompt.
- **The bet:** four buttons, 0 / 25 / 50 / 100% of the current score.
- **Floor:** a player with less than `P` points may bet up to `P` anyway ("house money"), so the bottom half isn't locked out.

**Rules.**
- The question's normal points still apply.
- On top of that, the bet is **won if `fraction = 1`** and lost otherwise, including no answer. It's lost, not refunded, when the player disconnects after betting.
- The score never goes below 0.
- A 0-point (warm-up) question can't be a wager question.

**Network.** One ack per bet. The bets stay private until reveal. The presenter shows only "N players went all in".

**Protocol + checkpoint.** A new phase plus per-player bets, so `PROTOCOL_VERSION` bumps (to 8). `SNAPSHOT_VERSION` stays at 1: like phases 8–9, the new fields get defaults in `fromSnapshot`, so a game saved before the deploy still comes back.

**As built.** Bets are stored per question (`LivePlayer.bets`) and settled at reveal; reports read them from a `game_wagers` table. `host:next` now carries the phase and question the host's screen showed, and a stale press is ignored: otherwise "Close the bets" pressed just as the last bet arrived would close the freshly opened question. Two awards use bets: High roller (biggest bet won) and All in (most all-in bets).

### Phases 11–12 — New question types

**Registry refactor first.** Today every type is "options with keys": tallies, reveal distribution and `game_answers` all assume answer = key list. A refactor step comes first:
- each type owns its answer shape, its live tally and its reveal summary;
- the engine stores the answer as opaque JSON.

The current three types keep working unchanged, and that's what the tests check.

| Phase | Type | Player UI | Grading | Reveal |
|---|---|---|---|---|
| 11 | **Closest number** | Numeric keypad (slider optional per question) | Full points within a tolerance set by the author, falling off linearly to 0 at a "max distance" | The answer, a histogram of guesses, the closest players |
| 11 | **Order it** (3–6 items) | **Tap in order** (1, 2, 3…), since drag is fiddly on phones; tap again to undo | Partial credit per item in the right position, or all-or-nothing | The correct order, % who got each position right |
| 12 | **Match pairs** (3–5 pairs) | Tap a left item, then a right one; colours show the links | Partial credit per correct pair | Correct links, % per pair |
| 12 | **Pin on image** | Tap the image; zoom on phones; confirm button | Full points within a radius, falling off to 0 at a max distance (both set by the author, in % of the image) | All pins as dots / a heat map over the image, plus the target |

**Phase 11 as built.** Each type module now owns `accept` (does the answer fit this question), `solution` and `summarize` (the reveal: choice = picks per key; number = histogram + closest 3 + median; order = right per position + perfect count) and `describe` (CSV). `RevealInfo` is `{ solution, summary, answered, explanation }`; the host gets `solution` (was `correctKeys`) and `liveSummary` (was `liveCounts`). Answers are stored as the type's own JSON in `LivePlayer.answers` and `game_answers`; migration 008 unwraps old true/false and single rows, checkpoints from before are upgraded on restore (`fromKeys`, reveal rebuilt). Reports send `question` + `solution` + `summary`, rendered by the same client `Board` as the live reveal. On the client, `live/types.tsx` (`TYPE_UIS`) is the live half of the registry. `PlayerSelf.questionIndex` fixes a race where a new question's state arrived before the player's own view. Protocol 9.
- **Closest number:** `answer`, `tolerance`, `maxDistance`, `decimals` (0–3), `unit`, optional `slider {min, max}`; on-screen keypad (a physical keyboard works too) or a slider. The histogram covers the slider, or ± the scoring window around the answer, with outlier bars at both ends. New award: Bullseye (most spot-on guesses).
- **Order it:** 3–6 items, partial or all-or-nothing; tap in order, tap again to take one back; items are scrambled by a seed (the question id) and never shown in the right order; per-player shuffle with the quiz setting. Herd mentality only counts types with options to pick.

**Phase 12 as built.** Protocol 10. A new optional registry hook `distance` (how far an answer landed) feeds the Eagle eye award: per scored question, the present player closest to the target (ties go to the faster one), counted only when at least 2 players pinned.
- **Match pairs:** 3–5 pairs, each side text and/or image with its own id, partial or all-or-nothing. Both columns are scrambled by a seed (the question id); if the right column would line up with the left, it's rotated. Phones: tap either side, then its partner; a linked pair shares a letter and colour; tap a linked item to undo it. Reveal: the right pairs with % right per pair and how many matched every pair. CSV: "France → Paris | Spain → Madrid".
- **Pin on image:** needs an image and a target; `radius` (full points) and `maxDistance` (0 points) are fractions of the image's **longer side**, using `aspect` (width / height, recorded by the editor when the image loads), so circles stay round on any picture. Pins are 0–1 fractions of the image. Phones: tap to place, zoom 1×/2×/3× to fine-tune, then "Pin it here". Reveal: every pin as a dot plus a heat map (canvas, alpha builds up, coloured blue → red), the target and its circle, the 3 closest players and how many landed inside. The question image isn't repeated in the header (`ownsImage`).

- **Pin answers:** coordinates are stored as 0–1 fractions of the image, so screen size doesn't matter.
- **Pin reveal:** 50 pins is a ~1 KB message.
- **Editor:** Pin on image is the heaviest one (placing the target and radius on the image), so it goes last.

### Phase 13 as built — Picture reveal

Protocol 12 (11 at first). An optional `reveal` on any question with an image (not on types that
draw their own image, i.e. Pin on image: registry flag `ownsImage`). Settings:
`effect`, `until` (share of the answer time at which the picture is clear, 25–100 %)
and per effect:

| Effect | What it does | Parameters |
|---|---|---|
| Pixelated | Starts as a few big pixels, resolution grows | `pixels` across at the start (3–48) |
| Zoomed in | Starts zoomed on a spot, zooms out | `zoom` (1.5–100×, logarithmic slider), `focus` (tap the preview) |
| Blocked out | Black squares taken away one by one | `grid` columns (3–16), `pattern` |
| Blurred | Starts out of focus, sharpens | `blur` (0.5–15 % of the width) |
| Spotlight | Dark except a circle that grows from a spot | `radius` (2–50 %), `focus` |
| Shuffled tiles | The picture cut up and shuffled; tiles slide back | `tiles` columns (2–8), `pattern` |

Patterns: random, spiral (middle last), from the centre, rows, columns, diagonal.

- **No big screen needed:** phones get the picture and draw the same effect
  (also after answering, so players watch it clear up). The first version kept
  the image from phones until the reveal, but that made a big screen
  mandatory; a determined player could now pull the file from the network tab,
  which we accept. The host screen draws the effect too (it may be projected);
  peek shows it clear.
- **Pixelate:** pixel rows follow the columns with no cap (`pixelRows`), so pixels
  stay square up to full resolution.
- **Same frame everywhere:** progress comes from the server clock (`openedAt`,
  `closesAt`, `pausedAt`), so pause, resume and a restart pick up where it was.
  Random patterns are seeded by the image ref. Maths in `shared/reveal.ts`,
  drawing in `client/src/live/Reveal.tsx`, editor (with a scrub/play preview) in
  `client/src/questionTypes/RevealEditor.tsx`.

### Phase 14 as built — Private quizzes and preview features

So new question types (or settings) can be tried before they're official.

- **Private quizzes:** a "🔒 Private" switch in the editor (`PUT /quizzes/:id/visibility`,
  outside the document so it doesn't bump the revision). Other hosts don't see a
  private quiz in the library, and get `not_found` when they open, duplicate or
  host it. Admins see everything. A copy of a private quiz stays private. Players
  are unaffected (they join with the PIN). An admin changing someone else's
  quiz is audited (`quiz.visibility`).
- **Features** (`shared/features.ts`): every question type plus the `reveal`
  and `wager` settings. Each is either *Everyone* or *Admins only*, set in
  Admin → Settings → Features (`featureAccess` app setting, audited per
  feature). A feature never set there gets its default, so a type module with
  `preview: true` ships as admins-only.
- **Rules** (server, mirrored by the editor):
  - Hosts can't add an admins-only feature. Questions that already use it can
    be kept and edited (`addedRestricted` compares per question id).
  - Hosts can't import, duplicate or host (`feature_restricted`) a quiz that
    uses one.
  - Nobody adds one to a public quiz, or makes a quiz that uses one public
    (`preview_public`). The admin makes the test quiz private first.
  - In the editor, hosts don't see the feature. Admins see it marked 🧪, and
    disabled with a hint in a public quiz.
- **Releasing** a feature = setting it to Everyone. A public quiz that used a
  feature before it was held back stays public: others can view it but can't
  host or copy it.

### Phase 15 as built — Coin catch (first mini game, preview)

A WarioWare-style mini game as a question type (`catch`, 🪣 "Coin catch"),
shipped with `preview: true`, so it's admins-only until released in
Settings → Features.

- **The game:** coins and mines rain down; players drag a bucket (finger,
  mouse, or ←/→ / A/D) to catch coins. A mine in the bucket ends their game,
  but they keep the coins they caught. The settings are the number of coins and
  mines, the speed (the rain speeds up as it goes) and the goal: coins for full
  points. A player scores points × min(1, coins / goal). There's no speed bonus
  (`untimed` in the registry). Length = the question's time limit (10 s–2 min).
- **Runs on the phone** (`shared/catchGame.ts`): a deterministic integer
  simulation in 40 ms ticks, timed by the server clock: tick 0 is
  `openedAt + 1.5 s`, and it ends 1 s before `closesAt`. Nothing goes over the
  network while it's played. At the end the phone sends one answer: its claimed
  outcome plus the bucket's target for every tick (≤ 3,000 ints).
- **Server-authoritative anyway:** each game has a secret `seed`, and each
  question's seed is `sha256(seed:index)`. It goes to everyone (`playSeed`)
  only while the question is open, so all phones and the big screen get the
  same rain. The engine passes `{ seed, maxTicks }` to `acceptAnswer`, and the
  type's `settle` replays the moves, capped at the ticks the server clock
  allows. The phone's claim is ignored. Only `{ coins, mine, ticks }` is stored.
  A bot that computes a perfect path from the seed is still possible; it's a
  party game.
- **Screens:** the phone shows a canvas (sprites, "+1" pops, an explosion,
  and a vibration at the end). Moves are kept in `sessionStorage`, so a reload
  carries on. The big screen and the host screen show the same rain with no
  bucket. The reveal shows a "coins caught" chart, the top 3, how many reached
  the goal and how many blew up. The editor has a "▶ Try it" button that plays
  a fresh rain on the spot.

### Phase 16 — physical controllers (web side and firmware built; boards next)

Up to 6 buzzer-style controllers (1 big + 4 small buttons, ESP32-C3) talk by
ESP-NOW to a master ESP32 on the laptop's USB; the presenter page reads it with
Web Serial and plays each controller as a seat in a normal online game, so
scoring stays on the server and phones can join too. Hardware, firmware and the
radio/serial protocols: [`hardware/CONTROLLERS.md`](./hardware/CONTROLLERS.md).

As built (web side):
- **Seats are players.** `LivePlayer.seat` (1–6, clientId `seat:N`, which no
  phone can use). The presenter's host socket owns them: `host:seat` joins or
  wakes one (no name blocklist: the host is trusted), `host:seatAnswer` /
  `host:seatBet` answer for it. When that socket goes, its seats go offline, so
  nobody waits for them. They get the presenter's RTT credit. Kicking a seat
  doesn't ban it.
- **Pads in the registry.** A type that fits the buttons has a `pad`
  (`shared/questionTypes/pad.ts`): button k = the k-th tile on screen.
  `pickOnePad` (true/false, single), `togglePad` (multi: tick, send with the
  big one), `sequencePad` (order: press in order, the last fills itself in, big
  = start over); ≤ 4 options. The wager's pad is the four stakes.
- **Buttonless questions** (no pad, or too many options) block `host:start` in
  a game with seats (`seats_incompatible`); the lobby lists them and
  `host:skip` drops them from that game's copy of the quiz.
- **Lights** are pure (`seatLights` in `shared/controllers.ts`), shaped like the
  serial `L` line: join = white pulse, options in tile colours, ticked = white,
  big = white pulse when pressing it does something, locked in = seat-colour
  flash, reveal = green / amber / red flash.
- **Simulator.** 🎮 on the presenter turns it on (remembered per tab): rows
  1–5, 6–0, Q–T, Y–P, A–G, Z–B are the six controllers (▲ ◆ ● ■ then big), and
  the strip under the stage shows clickable pads lit like the hardware. Space
  still advances; pause moves to a header button.

- **USB master (Web Serial).** "🔌 Connect controllers" on the strip picks the
  port (Chrome/Edge); later visits reconnect it without asking, and so does
  plugging it back in. `HELLO?` every second until it answers, then `SEATS?`
  every 5 s (also the keep-alive). `P` lines are presses; each seat's lights go
  out as an `L` line with only the groups that changed; a buzz when a seat joins
  and on a right answer. Seats follow their controller: on → online, off / out
  of range / receiver unplugged → offline. With hardware the strip shows only
  status (✓, battery, switched off, not paired) and a pairing panel (`PAIR n`,
  `UNPAIR n`). Disconnect switches controllers off. Tested in Chromium against a
  scripted fake `navigator.serial`.

- **Firmware** (`hardware/firmware/`, Arduino-ESP32 3.x; README there).
  Controller: buttons polled at ~1 kHz with an eager debounce (the wake-up
  press and its release aren't sent), an outbox with one packet in the air
  (a failed press is re-sent with the same seq), search → connected → lost
  after 5 s, pairing by channel hopping, lights at 50 fps under a ~200 mA cap,
  low-battery blink, sleep on `SLEEP` / 15 min idle / 2 min without a master /
  empty battery, USB debug commands. Master: callbacks only queue (presses
  first), per-seat duplicate drop, ON/OFF reports, the serial commands (parser
  in `commands.h`), keep folded into a per-seat look that is always sent whole
  (re-sent on comeback or a "fresh" `HELLO`), idle lights 15 s after the app
  goes quiet, BOOT-button pairing, status LED. Both compile against core
  3.3.10; the pure parts have native tests (`test/run.sh`). Two small protocol
  additions: HELLO flag bit 3 "fresh", and `batt_mv` 0 = no reading (shown as
  no reading by the web app).

Next: the acceptance tests in the spec (§8) with real boards.

### Phase 17 as built — Party types (previews, controller-friendly)

Five types that play as well on the controllers' buttons as on phones. All are
`preview: true` (admins-only until released in Settings → Features), so a quiz
using them stays private.

- **Stop the clock** (`clock.ts`): a clock counts up, hides after `shownSec`,
  and players stop it as close to `targetSec` as they can. The server's time
  is the answer (`stamp`); full points within 0.1 s, nothing beyond
  ±`marginSec`. No countdown on screen (`hidesClock`), no speed bonus
  (`untimed`). Pad: the big button.
- **Cash out** (`cashout.ts`): a pot grows (`potShare`: time^1.5) and crashes
  at a seeded moment between 15 % and 95 % of the time limit (`cutoff`, from
  the server-only `questionSeed`, never sent to a screen). Cashing out banks
  the pot; at the crash answers are refused (`too_late`) and the question ends
  (the engine's deadline is the crash + grace). The crash is written into
  answers only at close (`close`), so the host solution says nothing before.
  No countdown either. Pad: the big button.
- **Odd one out** (`odd.ts`): options without a right one; score =
  (answered − same pick) / (answered − 1), so a lone pick earns everything and
  a unanimous one nothing. Re-scored at close (`close`) once every pick is in.
  Pad: pick one.
- **Echo** (`echo.ts`, `shared/echoGame.ts`): a Simon-style mini game on the
  four buttons; the sequence comes from `playSeed`, one step longer each
  round, full points at `goal` rounds. Phones and seats (run by the presenter
  page, `clocked` pad + `due` answer) send every press once; `settle` replays
  them and caps the rounds by the time it takes to show them.
- **Buzz in** (`buzz.ts`): the first to buzz gets the turn and the main clock
  stops (`LiveGame.buzz`, checkpointed; `BuzzInfo` in the public state).
  Options mode: the player picks within `answerSec`. **Judged** (`judged`
  flag): no options anywhere; the player says the answer and the host marks it
  (`host:judge`, ↑ / ↓ on the presenter; the host screen shows `answer` only
  while peeking, the presenter never). Wrong = −`penalty` % (never below 0),
  and the others can buzz again; right ends the question. Players who never
  buzzed aren't idle and keep their streak. Engine: `buzzIn`, `turnAnswer`,
  `judge`, `endTurn`/`dropTurn` (disconnect, kick), pause and restart shift
  the turn. The type module provides `turns` (turn length, verdict answer), so
  the engine never builds an answer itself. Events: `player:buzz`,
  `host:seatBuzz`, `host:judge` (`PROTOCOL_VERSION` 15).
- **Pads got a context** (`PadContext`: ms since open, seed, whose turn) and
  optional `look` (lights), `due` (send now) and `clocked` (re-render while
  open); the big button can be `go` / `seat` / `turn` / `off`.
- **Fairness note:** phones and seats race for a buzz with different lag
  (Wi-Fi vs USB); the server's arrival order decides.

Next: playtest the five with real people, then release the ones that work
(Settings → Features).

### Phase 18 — New Year's Eve games (six controllers, one quizmaster)

Five games from a friend's briefing, in four steps. The app's own button
colours and shapes stay.

**Step 1, as built:**
- **Games within a quiz** (`shared/games.ts`): named runs of questions, each
  with its own reading time. Scores show only when a game ends; tied teams share
  a position. Settings: `startPoints`, and `positionBonus` (points won, bets
  included, × 0.95 / 1 / 1 / 1.05 / 1.1 / 1.2 by position after the last game).
- **Year in Review**: single choice + `speedSteps` (100 % in the first second,
  10 % less each second, never under 50 %). The question shows first; the
  answers and the clock come together.
- **Password**: judged Buzz in + `aloud` (only the host's screen has the
  question, no time limit) + `letter` (big on screen, with a strip of how each
  letter went).
- The editor's "Add a game" sets either up (Password: a question per letter).

**Step 2, as built:** The Price is Right (`price`, a preview type). The counter
is `(max + 1)^(time share) - 1`, so each power of ten takes about as long; the time limit
is its speed. The big button locks in what the server's clock says it showed.
Closest without going over 100, then 15 less per place, 0 for 6th, for going
over and for not pressing; the same number shares a place. A lock-in shows
without saying whose (`quiet`).

**Step 3, as built:** Pass the Bomb (`bomb`, a preview type). One fuse of
about a minute (50 s that show, then a random 5–15 s inside the bomb) runs across all its questions, and only burns while one is open. A right
answer passes the bomb to a random other team and never resets the fuse; a wrong
one cuts 10 s (which can set it off) and brings the same team a new question.
Boom: −100, never below 0. Next lights a new fuse, on a random team, with the
game's reading time. A fuse gets through about ten questions; "Finish this game
now" (any game, at a reveal) leaves the unused ones out. If they run out first,
the bomb is defused. A quiz now holds up to 200 questions.

**Step 4, as built:** Poisonous Dart (`dart`, a preview type). The question
shows and teams have 30 s to outbid each other with their five buttons (20, 50,
100, 150, 200). Only a higher bet takes the lead, so the first one stands on a
tie, and 200 ends the betting at once. The highest bidder has 15 s to pick a
team (▲ ◆ ● ■ and the big button; otherwise it's drawn), which then sees the
answers and has 15 s. Right: it wins the stake and the bidder loses it, never
below 0. Wrong or too late: the bidder wins it. A team without points can bet;
the position bonus applies to what's won. Nobody bets: nothing happens.

**Backup, as built:** a phone can stand in for any controller, at any time. On
the big screen: 🎮 → "Use a phone" → the team → scan the code. It shows the same
five buttons and lights and plays as that seat, so the team keeps its score. The
extra trip its presses take counts in the seat's latency credit.
