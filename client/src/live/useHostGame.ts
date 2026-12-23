import { useEffect, useState } from 'react';
import type { HostGameState, LiveErrorCode } from '../../../shared/protocol';
import { socket, syncClock } from '../socket';

/**
 * Attach this (logged-in host) socket to a live game and follow its state.
 * Used by both the control screen and the presenter view; any number of host
 * screens can be attached at once, and each re-attaches after a reconnect.
 */
export function useHostGame(pin: string): { g: HostGameState | null; error: LiveErrorCode | null } {
  const [g, setG] = useState<HostGameState | null>(null);
  const [error, setError] = useState<LiveErrorCode | null>(null);

  useEffect(() => {
    const onState = (s: HostGameState) => {
      syncClock(s.serverNow);
      setG(s);
    };
    const attach = () => socket.emit('host:attach', { pin }, (r) => !r.ok && setError(r.error));
    socket.on('host:state', onState);
    socket.on('connect', attach);
    if (socket.connected) attach();
    return () => {
      socket.off('host:state', onState);
      socket.off('connect', attach);
    };
  }, [pin]);

  return { g, error };
}

/** Join link players can open directly (the landing page reads ?pin=). */
export const joinUrl = (pin: string) => `${location.origin}${import.meta.env.BASE_URL}?pin=${pin}`;
/** What a phone opens to stand in for a seat's controller (the key after # never reaches a server log). */
export const phonePadUrl = (pin: string, seat: number, key: string) => `${location.origin}${import.meta.env.BASE_URL}pad/${pin}/${seat}#${key}`;
/** The join address without scheme or PIN, for reading off a screen. */
export const joinHost = () => `${location.host}${import.meta.env.BASE_URL}`.replace(/\/$/, '');
export const spacedPin = (pin: string) => `${pin.slice(0, 3)} ${pin.slice(3)}`;
