// Socket protocol shared by client and server. One source of truth: change
// here first. Bump PROTOCOL_VERSION whenever an event's shape changes, so a
// stale browser tab (open across a deploy) is told to reload instead of
// sending messages the new server no longer understands.
export const PROTOCOL_VERSION = 1;

export interface HelloRequest {
  protocol: number;
}

export type HelloResponse =
  | { ok: true; protocol: number; serverTime: number }
  | { ok: false; error: 'protocol_mismatch'; protocol: number };

export interface ClientToServerEvents {
  hello: (req: HelloRequest, cb: (res: HelloResponse) => void) => void;
}

// Live-game events (game:state, game:you, answer:ack, host:tally) land here in phase 3.
export interface ServerToClientEvents {}

/** GET {BASE}/health — also polled by deploy/redeploy.sh to wait for idle. */
export interface HealthResponse {
  ok: true;
  protocol: number;
  liveGames: number;
  players: number;
}
