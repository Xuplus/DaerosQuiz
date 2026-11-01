import { io, type Socket } from 'socket.io-client';
import type { ClientToServerEvents, ServerToClientEvents } from '../../shared/protocol';

// In dev the Vite app (5175) talks to the server (3002); in prod they share
// the same origin so io() with no URL is correct.
const URL = import.meta.env.DEV ? 'http://localhost:3002' : undefined;

// When the app is served under a sub-path (e.g. /daerosquiz/), Vite sets
// BASE_URL to '/daerosquiz/'. Socket.IO must use the matching path so requests
// route to this game's backend and not another service on the domain.
const SOCKET_PATH = `${import.meta.env.BASE_URL}socket.io`;

export const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io(URL, {
  path: SOCKET_PATH,
  autoConnect: true,
});

// Persistent player identity for reconnection (used from phase 3).
const KEY = 'daerosquiz.clientId';
export function getClientId(): string | undefined {
  return localStorage.getItem(KEY) ?? undefined;
}
export function setClientId(id: string): void {
  localStorage.setItem(KEY, id);
}
