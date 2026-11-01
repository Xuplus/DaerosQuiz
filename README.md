# Daero's Quiz

A realtime quiz game for [elnuevos.es](https://elnuevos.es/daerosquiz). Hosts
build quizzes (true/false, single and multi-select, with images); players join
from their phones with a PIN and race the clock for points.

Status: **phase 10** — host accounts with admin approval, admin user
management, and the quiz editor: true/false, single and multiple choice,
images on questions and answers, autosave, a shared library, JSON
import/export — and live games: PIN join from any phone, server-timed
questions with speed scoring and streaks, per-player answer shuffle,
reveal with answer distribution, leaderboard and podium, host controls
(pause, lock, kick, end), reconnect-safe — and a big-screen presenter
view with a join QR code, sounds, lobby music and animations — and
restart-safe: a deploy or crash mid-game pauses it and picks it back up —
and game reports (final standings, per-question results, CSV export) plus
full admin pages: users, all quizzes (restore, transfer), live games,
sign-up policy (approval / invite code / closed), limits and an audit log —
and launch privacy: a player-name blocklist, host rename, a privacy page
(`/daerosquiz/privacy`), account self-delete and player names forgotten
after N days (admin setting, default 90) — and streak flames, a comeback
bonus for players in the bottom half, and emoji reactions between questions
on phones and the big screen — and end-of-game awards (up to 6, shown one
by one after the podium; admins can rename, restyle or switch each off) plus
a personal card on every phone — and wager questions, where players bet
part of their score before the question opens. See
[`PLAN.md`](./PLAN.md) for the design and roadmap, and
[`CLAUDE.md`](./CLAUDE.md) for conventions.

## First admin

On the server, after deploying:

```bash
cd ~/DaerosQuiz && npm run create-admin -- --email you@example.com --name "Your Name"
```

Then log in at `https://elnuevos.es/daerosquiz/login`; pending sign-ups show
under **Admin**. **Admin → Settings** sets who may sign up (approval, invite
code or closed) and the per-game player and per-host game limits.

## Backups

```bash
npm run backup   # → ~/.local/share/daerosquiz/backups, keeps the newest 14
```

`deploy/redeploy.sh` schedules it nightly in the deploy user's crontab (once,
if no `daerosquiz-backup` line is there yet):

```
15 4 * * * cd $HOME/DaerosQuiz && npm run -s backup >> $HOME/.local/state/daerosquiz-backup.log 2>&1
```

To restore: `pm2 stop daerosquiz`, copy a backup over
`~/.local/share/daerosquiz/quiz.db` (and delete any `quiz.db-wal` /
`quiz.db-shm` next to it), `pm2 start daerosquiz`.

## Develop

```bash
npm install
npm run dev:server   # http://localhost:3002
npm run dev:client   # http://localhost:5175
```

## Deploy

First time, on the VPS as the deploy user:

```bash
git clone https://github.com/YOUR_USERNAME/DaerosQuiz.git ~/DaerosQuiz
cd ~/DaerosQuiz && bash deploy/setup.sh
```

Then add the route from [`deploy/Caddyfile`](./deploy/Caddyfile) to the
domain Caddyfile (ElNuevos repo) and register the repo in the ElNuevos webhook
`deploy.config.json`. After that, pushes to `main` redeploy automatically via
`deploy/redeploy.sh`, which waits (up to 10 min) while live games are running.
If a restart happens mid-game anyway, the game is restored from its checkpoint,
paused; players' pages reconnect by themselves and the host presses Resume.

## Load test

Against a local server, with an active host account:

```bash
LOADTEST_EMAIL=host@example.com LOADTEST_PASSWORD=… npm run loadtest -- --url http://localhost:3002 --bots 200
```

It creates a quiz, has 200 bots join (one IP, like a venue's Wi-Fi) and answer
every question, prints the answer-ack latency and deletes the quiz. Joins are
rate-limited per IP, so leave a minute between runs.
