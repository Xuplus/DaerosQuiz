import { CSRF_HEADER, type ApiError, type ApiResult } from '../../shared/api';

// REST helper. Same-origin under BASE_URL (e.g. /daerosquiz/api/...); in dev
// Vite proxies /api to the server. Never throws: network failures come back
// as { ok: false, error: 'server_error' } so callers handle one shape.
const API = `${import.meta.env.BASE_URL}api`;

export async function api<T extends object = object>(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<ApiResult<T>> {
  try {
    const res = await fetch(`${API}${path}`, {
      method,
      credentials: 'same-origin',
      headers: {
        [CSRF_HEADER]: '1',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return (await res.json()) as ApiResult<T>;
  } catch {
    const err: ApiError = { ok: false, error: 'server_error' };
    return err;
  }
}
