# Daero's Quiz

A realtime quiz game for [elnuevos.es](https://elnuevos.es/daerosquiz). Hosts
build quizzes (true/false, single and multi-select, with images); players join
from their phones with a PIN and race the clock for points.

Status: **phase 4** — host accounts with admin approval, admin user
management, and the quiz editor: true/false, single and multiple choice,
images on questions and answers, autosave, a shared library, JSON
import/export — and live games: PIN join from any phone, server-timed
questions with speed scoring and streaks, per-player answer shuffle,
reveal with answer distribution, leaderboard and podium, host controls
(pause, lock, kick, end), reconnect-safe — and a big-screen presenter
view with a join QR code, sounds, lobby music and animations. See
[`PLAN.md`](./PLAN.md) for the design and roadmap, and
[`CLAUDE.md`](./CLAUDE.md) for conventions.

## First admin

On the server, after deploying:

```bash
cd ~/DaerosQuiz && npm run create-admin -- --email you@example.com --name "Your Name"
```

Then log in at `https://elnuevos.es/daerosquiz/login`; pending sign-ups show
under **Admin**.

## Backups

```bash
npm run backup   # → ~/.local/share/daerosquiz/backups, keeps the newest 14
```

Schedule it nightly with `crontab -e` (as the deploy user):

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
`deploy/redeploy.sh`, which waits while live games are running.
