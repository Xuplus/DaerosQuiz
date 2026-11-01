import { io, type Socket } from 'socket.io-client';
import type { ClientToServerEvents, ServerToClientEvents } from '../../shared/protocol';

// Always same-origin: in dev, Vite proxies /socket.io to the server (:3002).
// When the app is served under a sub-path (e.g. /daerosquiz/), Vite sets
// BASE_URL to '/daerosquiz/'. Socket.IO must use the matching path so requests
// route to this game's backend and not another service on the domain.
const SOCKET_PATH = `${import.meta.env.BASE_URL}socket.io`;

export const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io({
  path: SOCKET_PATH,
  autoConnect: true,
});

// The server measures round-trip time with these pings to credit latency back
// on answers, so answer them immediately.
socket.on('srv:ping', (cb) => cb());

/**
 * Hosts are identified by the session cookie sent on the socket handshake, so
 * the socket must reconnect after logging in or out to pick up the change.
 */
export function reconnectSocket(): void {
  socket.disconnect();
  socket.connect();
}

// ---- server clock: every game state carries serverNow; countdowns use it.
let clockOffset = 0;
export function syncClock(serverNow: number): void {
  clockOffset = serverNow - Date.now();
}
export const serverNow = () => Date.now() + clockOffset;

// ---- player identity (no account): a random id per browser, plus the game PIN
// we're in, so a reload or a dropped connection rejoins with the same score.
const KEY = 'daerosquiz.clientId';
const PIN_KEY = 'daerosquiz.pin';

const storage = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string | null) => {
    try {
      if (v === null) localStorage.removeItem(k);
      else localStorage.setItem(k, v);
    } catch {
      /* private mode: identity just won't survive a reload */
    }
  },
};

let memoryClientId: string | null = null;
export function clientId(): string {
  let id = storage.get(KEY) ?? memoryClientId;
  if (!id) {
    id = crypto.randomUUID();
    storage.set(KEY, id);
  }
  memoryClientId = id;
  return id;
}

export const savedPin = () => storage.get(PIN_KEY);
export const setSavedPin = (pin: string | null) => storage.set(PIN_KEY, pin);
