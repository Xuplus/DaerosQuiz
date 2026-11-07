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

- `shared/` — shared by client and server. Change here first.
  - `protocol.ts` — socket events + `PROTOCOL_VERSION`, live-game state shapes (`PublicGameState`, `PlayerSelf`, `HostGameState`).
  - `api.ts` — REST response types + `ApiErrorCode`s.
  - `schemas/` — zod schemas used by **both** the forms and the REST handlers (`auth.ts`, `quiz.ts` = quiz doc, settings, export envelope, `settings.ts` = app settings: sign-up policy, invite code, limits).
  - `questionTypes/` — **the question-type registry** (`true_false`, `single`, `multi` — sharing `choice.ts` —, `number` = Closest number, `order` = Order it, `match` = Match pairs, `pin` = Pin on image, `catch` = Coin catch, a mini game; previews: `clock` = Stop the clock, `cashout` = Cash out, `odd` = Odd one out, `echo` = Echo (mini game), `buzz` = Buzz in): per type a draft schema, `answerSchema`, `accept` (fits this question?), `playIssues`, `grade` (pure, 0–1), `toPublic`, `solution` + `summarize` (what the reveal shows), `describe` (CSV), `mapImages`; optional `pad` (`pad.ts`: playable with a controller's buttons — `pickOnePad` / `togglePad` / `sequencePad` / `bigButtonPad`; a `PadContext` gives ms since open, seed and whose buzz turn; optional `look` (lights), `due`, `clocked`), `settle` (mini games: replay the phone's moves from the question's seed), `stamp` (the server's time goes into the answer), `cutoff` (answers refused from then: Cash out's crash), `close` (re-score every answer at close: Odd one out), `turns` (Buzz in: the engine runs turns), `penalty`, `hidesClock`, `untimed` (no speed bonus), `pickedKeys` (herd award), `bullseye`, `distance` (Eagle eye: how far a pin landed), `fromKeys` (pre-phase-11 answers). `index.ts` has the dispatchers (`acceptAnswer`, `solutionOf`, `summarizeAnswers`…) and the `Answer` / `Solution` / `AnswerSummary` unions.
  - `reveal.ts` — picture reveal maths (`revealProgress` from the server clock, per-effect frames, seeded cell orders); a question's optional `reveal` setting lives in `questionTypes/common.ts` (`revealSchema`), `revealOf(q)` says if it applies (needs an image, not on `ownsImage` types); `revealHolds(r)` = the optional `hold` flag: stays at its starting level until REVEAL instead of clearing up (not on blocks).
  - Image cover: a question's optional `cover` (`coverSchema` in `questionTypes/common.ts`: `layers` = brush / box / pixelate / blur / sticker, `image` = the covered copy the browser flattened and uploaded, `of` = the picture it was drawn on). `coverOf(q)` says if it applies (like a reveal; a cover wins over a reveal), `coverReady` if the copy matches the picture (else `cover_empty` / `cover_unsaved` play issues). `toPublicQuestion(q, revealed)` swaps `image` for the copy until revealed and adds `cover` (the copy) so screens can wipe it off; `imagesOf`/`mapImages` include the copy.
  - `echoGame.ts` — Echo's sequence (from the play seed), timings and `echoView`/`echoPress`, shared by phones, the presenter's seats and the server's replay.
  - `catchGame.ts` — Coin catch's deterministic integer simulation (`CatchSim`, `catchDrops`, `replayCatch`), stepped by phones in 40 ms ticks of the server clock and replayed by the server.
  - `features.ts` — admin-held-back features (each question type + `reveal` + `cover` + `wager`): `featureAccess` setting overrides each feature's default (`preview: true` in a type module = admins-only), `featuresOf(q)`, `restrictedIn`, `addedRestricted`.
  - `scoring.ts` — pure `scoreAnswer()` (speed bonus formula), used by the editor's score hint and the live engine.
  - `controllers.ts` — physical controllers' seats: `MAX_SEATS`, colours, `seatPad(phase, question)` (what the buttons do now), `seatLights` (pure: what each button shows, shaped like the serial `L` line).
  - `controllerSerial.ts` — the USB master's serial protocol (hardware/CONTROLLERS.md §6), pure: `parseMasterLine`, `MasterReader` (lines from bytes, nothing before `HELLO`), `lightsCommand` (`L` line, `-` for unchanged groups), `idleLights`, `vibrateCommand`.
  - `names.ts` — `isNameAllowed()`: EN/ES player-name blocklist (checked on the join form and in the engine's `join`).
- `server/src/`
  - `app.ts` builds the server (BASE_PATH contract); `index.ts` opens the DB, listens, handles shutdown.
  - `db/` — SQLite (`better-sqlite3`). `index.ts` = open + migration runner; `migrations/NNN_*.sql` (never edit a shipped one — add a new file); `users.ts` = repo + `audit()` / `auditOnce()`; `settings.ts` = admin-editable app settings (cached, validated, defaults on bad rows); `retention.ts` = `purgePlayerNames()` (forget names in old games + kick/rename audit details); `quizzes.ts` (questions stored as JSON rows with `schema_version`); `media.ts` (magic-byte sniffing).
  - `auth/` — scrypt passwords, sessions (hashed tokens), rate limiter, Express middleware (`requireUser`, `requireAdmin`, CSRF header check).
  - `api/` — REST under `{BASE}/api`: `auth.ts` (`/auth/signup|login|logout|me|password|signup-policy`, `DELETE /auth/account` = self-delete: ends live games, deletes quizzes, hands still-shared media to the other quiz's owner), `admin.ts` (`/admin/users|quizzes|games/live|settings|awards|audit`), `reports.ts` (`/games` past games: list, `/:id` report, `/:id/csv`, delete), `quizzes.ts` (`/quizzes` CRUD, `?scope=library`, `/import`, `/:id/duplicate`), `media.ts` (`POST /media` raw image body; files served at `{BASE}/media/<ref>`).
  - `live/` — live games. `engine.ts` = **pure state machine** (fake-clock testable: lobby → [wager] → intro → open → reveal → leaderboard → podium → awards → ended, timing, scoring, streaks, pause); `views.ts` = **redaction** (public / self / host views); `manager.ts` = in-memory games, PINs, timers, coalesced broadcasts, RTT pings, results persistence; `awards.ts` = pure award rules (`pickAwards`, `playerCard`); `sockets.ts` = socket handlers + cookie auth for hosts; `checkpoint.ts` = game snapshots in `live_checkpoints` (restored at boot).
  - `db/results.ts` + migrations `003_games.sql`, `005_admin.sql`, `007_wagers.sql`, `008_opaque_answers.sql` — results written once at podium/end (only revealed questions count); `resultsRepo` builds reports from the stored quiz snapshot.
  - `scripts/` — `createAdmin.ts`, `backup.ts`, `loadtest.ts` (N bot players against a running server).
  - `*.test.ts` (node:test via tsx) + `testUtil.ts` (in-memory DB server + cookie-keeping client).
- `client/src/` — Vite + React Router. `App.tsx` (routes, `Shell` header, `RequireUser` guard), `auth.tsx` (session context), `api.ts` (fetch helper), `features.ts` (`useFeatureGate`: on / 🧪 preview / off per feature), `forms.tsx` (shared-schema validation + error display), `media.ts` (client-side resize → upload), `useAutosave.ts`, `pages/` (`HostHome` = my quizzes + library, `Editor`, `Play` = player phone, `HostLive` = host control, `Present` = big screen: no header, keyboard Space/P/F/M, `Reports`/`Report` = past games, `Privacy`, `Account` (password + delete account), `Admin` = tab layout over `admin/` (`Users`, `Quizzes`, `LiveGames`, `Settings`, `Awards`, `Audit`)), `live/` (answer tiles, countdown, leaderboard + podium, `Flame` (streaks), `Reactions.tsx` (emoji bar + floating layer), `Awards.tsx` (award card/list + personal card), `Wager.tsx` (bet screen + wager badges), `types.tsx` = **live half of the registry** (`TYPE_UIS`: per type the phone `Input` / `Locked` / `Result` and the shared-screen `Board` for presenter, host and report; `ownsImage` (shared registry flag) types draw the question image themselves, so headers use `headerShowsImage(q)`), `Reveal.tsx` (picture reveal: `LiveReveal` / `RevealImage`, drawn by `QuestionHeader` when given a `clock`), `components.tsx#QuestionImage` (a covered picture: the copy, then `Uncover` wipes the cover off at REVEAL), `Catch.tsx` (`CatchField`: the mini game's canvas, played on phones, watched on big screens), `partyTypes.tsx` (live UIs of the five party types, registered in `TYPE_UIS`), `clock.ts` (`questionClock`: the question's clock with a buzz turn counted as a pause; `livePlay`), `Pin.tsx` (`PinCanvas`: image + target/rings SVG + dots + canvas heat map, used by the pin editor, phone and boards), `useHostGame` = attach a host screen, `QrCode`, `sound.ts` = Web Audio sfx + lobby music, `Confetti`, `useWakeLock`, `useStartGame`), `controllers/` (`useControllers` = the presenter answering for seats, from the USB master or else the keyboard; `serialMaster.ts` = Web Serial connection (`useSerialMaster`: remembered port, unplug/replug, `HELLO?`/`SEATS?` timers); `keyboard.ts` = the simulator's key rows; `SeatStrip.tsx` = on-screen pads (simulator) or status-only cards (hardware: never a seat's choice), pairing + `ButtonlessWarning`; `webSerial.d.ts`), `questionTypes/` (new/convert helpers + `editors.tsx` per type + `RevealEditor.tsx` + `CoverEditor.tsx` = the cover painter: every change clears `cover.image`, the copy is flattened and uploaded after a pause), `cover/draw.ts` (canvas drawing of a cover, flattening, hit-testing), `i18n.ts` (EN/ES).
- `hardware/` — `CONTROLLERS.md`: spec for the physical button controllers (ESP32-C3 controllers → ESP-NOW → ESP32 master → USB Web Serial → presenter page), incl. the radio and serial protocols the web app must follow.
  - `firmware/` — Arduino-ESP32 3.x sketches: `controller/` (C3: buttons, lights, sleep, pairing), `master/` (DevKit: ESP-NOW ↔ serial lines), `common/dq_radio.h` (packets, an Arduino library). Pure parts (`buttons.h`, `effects.h`, `commands.h`) are tested natively by `test/run.sh` (g++); `build.sh` compiles/flashes with arduino-cli. Keep the serial side in step with `shared/controllerSerial.ts`.
- `deploy/` — `setup.sh` (first-time, run as the deploy user), `redeploy.sh` (webhook; waits while games are live), `Caddyfile` (route snippet).

## Commands

```bash
npm install
npm run dev:server   # :3002 (DB in ~/.local/share/daerosquiz unless DATA_DIR is set)
npm run dev:client   # :5175, proxies /api and /socket.io to :3002
npm run typecheck
npm run test         # server tests: platform contract + auth/admin API
npm run build
hardware/firmware/test/run.sh   # firmware's pure parts (g++); hardware/firmware/build.sh needs arduino-cli
npm run create-admin -- --email you@example.com   # create/promote an admin (prompts for password)
npm run backup       # online SQLite backup into DATA_DIR/backups (keeps 14)
LOADTEST_EMAIL=… LOADTEST_PASSWORD=… npm run loadtest -- --url http://localhost:3002 --bots 200
```

Add new test files to the `test` script in `server/package.json`.

Always run `npm run typecheck` and `npm run test` after changes.

## Conventions that matter (don't break these)

- **Server-authoritative.** Clients send intents; scoring, timing and state live on the server. The server owns the clock — clients never report their own response time.
- **Redaction.** What's right (a correct option, the number, the order) must never reach a player before the REVEAL phase. The presenter view receives host state (with `solution`) but must never render it before REVEAL. Order-it items are always shown scrambled (`toPublic`, never in the right order); match columns are both scrambled, each side of a pair has its own id, and the right column is never left lined up with the left; a pin question's public view carries only `pin.aspect`, never the target. The intro phase strips `options` and `match`. A picture-reveal question's `image` does reach phones (games must work without a big screen), so every screen — phone, presenter, host — draws it through `LiveReveal` (progress from the server clock), never as a plain `<img>` before REVEAL (except the host's own peek). A covered picture is the opposite: the picture itself never leaves the server before REVEAL (`publicView`/`hostView` send the flattened copy; only `HostGameState.peekImage` carries the picture, for the host's peek, never rendered on the presenter); a cover whose copy isn't ready sends no picture at all.
- **Motion.** Every animation is CSS (keyframes without a `to` frame, so `.dim`/`:active` still apply) or checks `prefers-reduced-motion`; the global reduced-motion rule in `styles.css` switches them off.
- **Bump `PROTOCOL_VERSION`** in `shared/protocol.ts` whenever a socket event changes shape; stale tabs are told to reload.
- **Persistent data lives in `DATA_DIR`** (default `~/.local/share/daerosquiz`), never in the repo — the webhook deploys with `git reset --hard`.
- **Restart safety.** Every deploy restarts the process. `GameManager` checkpoints each game (immediately on a phase change, within 2 s otherwise, and on SIGINT/SIGTERM); at boot recent games are restored with players offline, a running question paused at the time it was saved, and `restored: true` until the host resumes. Any new `LiveGame` field must survive `toSnapshot`/`fromSnapshot` (bump `SNAPSHOT_VERSION` if the shape changes). `/health` reports `liveGames`; `deploy/redeploy.sh` still waits on it. Keep that field accurate.
- **Shared header UX.** The top bar (`Shell` in `client/src/App.tsx`) is a flow flex row — 🏠 home link (`href="/"`) + title on the left, language switch on the right. Don't absolutely-position controls.
- **Auth.** Session cookie `dq_sid` is `HttpOnly; SameSite=Lax; Path=/daerosquiz` (+ `Secure` behind Caddy via `trust proxy`). Only a SHA-256 of the token is stored. Every mutating API call must send `X-DQ: 1` (the client `api()` helper does). New hosts start `pending` until an admin approves; admins are created only with the CLI. Never return a `User` from the API — use `toPublic()`.
- **Adding a question type:** a module in `shared/questionTypes/` (copy `number.ts` or `order.ts`; the compile-time `_check` in `index.ts` lists what it must provide), register it in `shared/questionTypes/index.ts` (and add its `Solution`/`AnswerSummary` to the unions), add its editor to `TYPE_EDITORS` in `client/src/questionTypes/editors.tsx`, its conversion in `convertQuestion`, its live UI to `TYPE_UIS` in `client/src/live/types.tsx`, plus `type_<id>` strings. Nothing else should switch on `type`. Answers are opaque JSON to the engine, the checkpoint and `game_answers`. If an existing type's shape changes, bump its `schemaVersion` and upgrade old rows in `server/src/db/quizzes.ts#loadQuestion`.
- **Live games:** every rule change goes through `GameManager.mutate()` (it persists, re-arms the timer and decides between an immediate broadcast — phase/question/pause changed — and a coalesced 250 ms one). Never emit game state except via `views.ts`. Players get one identical `game:state` broadcast + their own `game:you` (it carries `questionIndex`: on a new question the state can arrive first, so only trust `myAnswer`/`optionOrder` when it matches); never per-player full state on every answer. The server's clock decides response time (minus ≤250 ms latency credit from `srv:ping` RTTs); first answer is final.
- **Drafts vs playable.** Quiz/question schemas are draft-tolerant (autosave accepts half-written questions). Playability = `playIssues()`; `host:open` refuses a quiz with issues.
- **Saves are whole-document with a `revision`** (optimistic concurrency → 409 `conflict`).
- **Images:** the browser resizes/re-encodes (≤1600 px WebP, strips EXIF); the server trusts only magic bytes (jpg/png/webp/gif, never SVG), names files randomly, serves them immutable with `nosniff` + `CSP default-src 'none'`. Files are shared by duplicated quizzes; only account self-delete removes files (the ones no other quiz uses), there is no other GC yet.
- **Admin actions are audited.** Every admin mutation writes an `audit_log` row (`audit()`; repeated edits of someone else's quiz use `auditOnce()`). New actions need an `audit_<action with . → _>` label in both languages.
- **Player names.** Every way a name gets in (`join`) goes through `isNameAllowed()`; the host's `host:rename` doesn't (the host is trusted). Names in games that ended more than `nameRetentionDays` ago (setting, 0 = keep) are blanked at boot and in the hourly sweep: reports/CSV show "Player N" for an empty name, so never key anything on a player's name.
- **Reactions are batched, never relayed.** `player:react` only counts a tap (one per player per `REACTION_COOLDOWN_MS`, only in `reactionsAllowed` phases: never while a question is on screen); `GameManager` sends one `volatile` `game:reactions` batch of counts per 500 ms to players + hosts. Don't add per-tap broadcasts.
- **Comeback bonus** (quiz setting): `markComeback` freezes who is strictly below the median score when a question starts (`LivePlayer.comeback`, checkpointed); `closeQuestion` adds `COMEBACK_SHARE` × points × fraction. New `LiveGame`/`LivePlayer` fields get a default in `fromSnapshot` so older checkpoints still load.
- **Awards.** The catalog is `shared/awards.ts` (presentation order; ★ ones always shown); rules are in `server/src/live/awards.ts`. A new award = a catalog entry + a `RULES` entry + EN/ES text. Admin overrides (`award_overrides`, NULL = default) are copied into the game when it opens (`LiveGame.awardStyles`), so edits never change a running game. Awards are picked once in `toPodium` and stored by `playerId` only (`games.awards_json`): resolve names from players/`game_players` at read time so name retention still works. Warm-up (0-point) questions don't count.
- **Wager questions** (`wager` + `hint` on a question, both optional; ignored on 0-point questions, see `isWager`): a `wager` phase (`WAGER_MS`) comes before the intro; `submitBet` fixes the stake from the score then (`wagerStake`: shares in `WAGER_SHARES`, at least the question's points — "house money"). `closeQuestion` settles it into `LiveBet.delta` (won only with fraction 1, never below 0); `QuestionResult.points` excludes it, the leaderboard's `gained` includes it. Views show bet counts only (`WagerInfo`); a player's own bet goes in `selfView`. Settled bets are saved to `game_wagers`.
- **`host:next` sends `{ phase, questionIndex }`** from the screen that was pressed; the server answers `wrong_phase` if the game has moved on, so a late tap never skips a step. Keep sending them from every host screen.
- **Private quizzes & preview features.** `quizzes.visibility`: someone else's private quiz is `not_found` to a non-admin everywhere (library, GET, duplicate, `host:open` — use `canSee`). Admins-only features (`shared/features.ts`): hosts can't add one (existing questions may keep it) nor import/duplicate/host a quiz that uses one; nobody puts one in a public quiz. A new question type that isn't official yet gets `preview: true` in its module.
- **Mini games** (`settle` types, e.g. Coin catch) run on the phone: no traffic while playing, one answer at the end carrying every tick's input. `PublicGameState.playSeed` (per game + question, only while open) gives every screen the same game; the engine replays the inputs (`acceptAnswer(q, a, { seed, maxTicks })`) and stores only the outcome, so never trust what the phone says it scored. Keep the simulation integer-only, so phone and server always agree.
- **Controller seats** (`LivePlayer.seat`, clientId `seat:N`): owned by the presenter socket that sent `host:seat`; when it disconnects they go offline (never block a question). Phones can never join or rejoin as `seat:N`. A game with seats can't start with buttonless questions (`seats_incompatible`; `host:skip` drops them from the game's doc in the lobby). New pads go in the type's module, never a `switch` on type. With a USB master the TV shows only ✓ per seat (the choice stays on the controller's own lights); lights go out as diffed `L` lines, so a `flash` runs once.
- **Buzz in** (`LiveGame.buzz`): one turn at a time, the main clock stops during it (`closesAt` null, `openedAt` shifted back on `resumeClock`). The engine never builds an answer: the type's `turns.verdict` does. A judged buzz has no options anywhere and is marked by `host:judge`; its `answer` reaches the host screen only while peeking and never the presenter. Turns survive pause, disconnect (`dropTurn`) and restart.
- **Limits come from settings.** Players per game and games per host are read from `settingsRepo` when a game opens (`LiveGame.maxPlayers`); don't reintroduce constants.
- **API errors** are `{ ok: false, error: ApiErrorCode }`. Adding a code means adding `err_<code>` to both languages in `client/src/i18n.ts`; field issues map to `field_<name>`.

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
