#!/usr/bin/env bash
#
# Unattended REDEPLOY for Daero's Quiz — used by the auto-deploy webhook.
# No sudo, no apt: it only waits for idle, rebuilds and restarts the app.
# First-time provisioning (Node, pm2, data dir) lives in setup.sh.
#
# Deploy gate: a restart would interrupt live quizzes, so this first polls
# /health and waits while games are running (up to DEPLOY_WAIT_MAX seconds,
# which must stay inside the webhook's 15-minute run timeout). FORCE=1 skips
# the wait.
#
# Usage: bash deploy/redeploy.sh   (the webhook runs `git reset --hard && this`)
set -euo pipefail

APP_NAME="daerosquiz"
PORT="${PORT:-3002}"
BASE_PATH="${BASE_PATH-/daerosquiz}"
DATA_DIR="${DATA_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/daerosquiz}"
DEPLOY_WAIT_MAX="${DEPLOY_WAIT_MAX:-600}"
export PORT BASE_PATH DATA_DIR

live_games() {
  # Prints the liveGames count, or nothing if the server isn't answering.
  curl -fsS --max-time 5 "http://127.0.0.1:$PORT$BASE_PATH/health" 2>/dev/null \
    | sed -n 's/.*"liveGames":\([0-9]*\).*/\1/p'
}

if [ "${FORCE:-0}" != "1" ]; then
  waited=0
  while live="$(live_games)" && [ "${live:-0}" -gt 0 ]; do
    if [ "$waited" -ge "$DEPLOY_WAIT_MAX" ]; then
      echo "==> Still $live live game(s) after ${waited}s — deploying anyway"
      break
    fi
    echo "==> $live live game(s) running; waiting before deploy (${waited}s/${DEPLOY_WAIT_MAX}s)"
    sleep 15
    waited=$((waited + 15))
  done
fi

echo "==> Installing dependencies (clean)"
# Fresh install (not npm ci) to avoid npm's cross-OS optional-deps bug
# (npm/cli#4828: rollup's native binary goes missing) breaking the build.
rm -rf node_modules package-lock.json
npm install --no-audit --no-fund

echo "==> Building"
npm run build

echo "==> Restarting pm2 process '$APP_NAME'"
if pm2 describe "$APP_NAME" >/dev/null 2>&1; then
  pm2 restart "$APP_NAME" --update-env
else
  pm2 start npm --name "$APP_NAME" --max-memory-restart 400M -- start
fi
pm2 save || true

# Nightly DB backup (npm run backup keeps the newest 14). Added once to the
# deploy user's crontab if no backup line for this app is there yet.
if command -v crontab >/dev/null 2>&1 && ! crontab -l 2>/dev/null | grep -q 'daerosquiz-backup'; then
  echo "==> Scheduling the nightly backup (crontab, 04:15)"
  mkdir -p "$HOME/.local/state"
  (crontab -l 2>/dev/null || true; echo "15 4 * * * cd $PWD && npm run -s backup >> $HOME/.local/state/daerosquiz-backup.log 2>&1") | crontab - || true
fi

echo "==> Done. Live at https://elnuevos.es${BASE_PATH:-/}"
