#!/usr/bin/env bash
#
# First-time VPS provisioning for Daero's Quiz (Ubuntu 22.04 / 24.04).
# Installs Node (if missing), creates the data dir, builds, and runs the app
# under pm2 AS THE DEPLOY USER — so the auto-deploy webhook (which runs as that
# user, without sudo) can later restart it via deploy/redeploy.sh.
#
# Run it ON THE SERVER, as the deploy user (e.g. ubuntu, NOT root), from inside
# the cloned repo. It uses sudo only for system packages and pm2 boot startup:
#
#   git clone https://github.com/YOUR_USERNAME/DaerosQuiz.git ~/DaerosQuiz
#   cd ~/DaerosQuiz
#   bash deploy/setup.sh
#
# Afterwards, add the Caddy route (ElNuevos/deploy/Caddyfile) and register the
# repo in ElNuevos/deploy/webhook/deploy.config.json. Re-running is safe.

set -euo pipefail

if [ "$(id -u)" -eq 0 ]; then
  echo "Run this as the deploy user, not root (pm2 must be owned by the webhook's user)." >&2
  exit 1
fi

APP_NAME="daerosquiz"
PORT="${PORT:-3002}"
# Sub-path the game is served under (https://elnuevos.es/daerosquiz).
BASE_PATH="${BASE_PATH-/daerosquiz}"
# Persistent data (SQLite DB, uploaded images, backups). Lives OUTSIDE the repo
# because the webhook deploys with `git reset --hard`.
DATA_DIR="${DATA_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/daerosquiz}"
export PORT BASE_PATH DATA_DIR
echo "    serving under PORT=$PORT BASE_PATH='${BASE_PATH:-/}' DATA_DIR=$DATA_DIR"

NODE_MAJOR_WANTED=22
if ! command -v node >/dev/null 2>&1; then
  echo "==> Installing Node.js $NODE_MAJOR_WANTED LTS"
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR_WANTED}.x" | sudo -E bash -
  sudo apt-get install -y nodejs
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
echo "    node $(node --version), npm $(npm --version)"
if [ "$NODE_MAJOR" -lt "$NODE_MAJOR_WANTED" ]; then
  # Not upgraded automatically: the other games on this box share this Node.
  echo "    WARNING: Node $NODE_MAJOR is older than $NODE_MAJOR_WANTED (Node 20 is EOL)."
  echo "             Upgrade with: curl -fsSL https://deb.nodesource.com/setup_${NODE_MAJOR_WANTED}.x | sudo -E bash - && sudo apt-get install -y nodejs"
fi

echo "==> Creating data dir"
mkdir -p "$DATA_DIR/media" "$DATA_DIR/backups"
chmod 700 "$DATA_DIR"

echo "==> Installing dependencies"
npm install --no-audit --no-fund

echo "==> Building"
npm run build

if ! command -v pm2 >/dev/null 2>&1; then
  echo "==> Installing pm2"
  sudo npm install -g pm2
fi

echo "==> Starting (or restarting) the app under pm2"
if pm2 describe "$APP_NAME" >/dev/null 2>&1; then
  pm2 restart "$APP_NAME" --update-env
else
  pm2 start npm --name "$APP_NAME" --max-memory-restart 400M -- start
fi
pm2 save

echo "==> Enabling pm2 on boot (for $USER)"
sudo env PATH="$PATH" pm2 startup systemd -u "$USER" --hp "$HOME" >/dev/null 2>&1 || true

# No firewall change: the app only needs to be reachable by Caddy on localhost.

echo ""
echo "============================================================"
echo "  Done. Daero's Quiz is running."
echo "  Local check:  curl http://127.0.0.1:$PORT${BASE_PATH}/health"
echo "  Via domain:   https://elnuevos.es${BASE_PATH:-/}  (once the Caddy route is added)"
echo ""
echo "  Logs:     pm2 logs $APP_NAME"
echo "  Restart:  pm2 restart $APP_NAME"
echo "============================================================"
