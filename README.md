# Daero's Quiz

A realtime quiz game for [elnuevos.es](https://elnuevos.es/daerosquiz). Hosts
build quizzes (true/false, single and multi-select, with images); players join
from their phones with a PIN and race the clock for points.

Status: **phase 0** — scaffold and deploy plumbing. See [`PLAN.md`](./PLAN.md)
for the design and roadmap, and [`CLAUDE.md`](./CLAUDE.md) for conventions.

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
