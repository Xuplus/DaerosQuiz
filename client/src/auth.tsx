import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { MeResponse, PublicUser } from '../../shared/api';
import type { LoginInput } from '../../shared/schemas/auth';
import { api } from './api';
import { reconnectSocket } from './socket';

interface AuthState {
  /** undefined while the first /me is in flight; null when logged out. */
  user: PublicUser | null | undefined;
  setUser: (u: PublicUser | null) => void;
  login: (input: LoginInput) => Promise<MeResponse>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState>({
  user: undefined,
  setUser: () => {},
  login: async () => ({ ok: false, error: 'server_error' }),
  logout: async () => {},
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<PublicUser | null | undefined>(undefined);

  useEffect(() => {
    void api<{ user: PublicUser }>('GET', '/auth/me').then((r) => setUser(r.ok ? r.user : null));
  }, []);

  const login = useCallback(async (input: LoginInput) => {
    const r = await api<{ user: PublicUser }>('POST', '/auth/login', input);
    if (r.ok) {
      setUser(r.user);
      reconnectSocket(); // so live-game host events see the new session
    }
    return r;
  }, []);

  const logout = useCallback(async () => {
    await api('POST', '/auth/logout');
    setUser(null);
    reconnectSocket();
  }, []);

  return <AuthContext.Provider value={{ user, setUser, login, logout }}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}
