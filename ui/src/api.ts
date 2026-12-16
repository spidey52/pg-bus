// Talking to the pg-bus admin API (/v1/admin/*). The admin token (ADMIN_TOKEN) lives in localStorage, under the same
// key the old page used, so a browser that was signed in stays signed in.
import { useSyncExternalStore } from 'react';

const TOKEN_KEY = 'pg-bus-admin-token';

export class AuthError extends Error {}

let token = localStorage.getItem(TOKEN_KEY) ?? '';
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const setToken = (t: string) => {
  token = t.trim();
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
  emit();
};
export const useToken = () =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => token,
  );

/** Is this the admin token? Checked before it is kept, so a wrong one never signs in. */
export async function checkToken(t: string): Promise<boolean> {
  const res = await fetch('/v1/admin/info', { headers: { Authorization: `Bearer ${t.trim()}` } });
  if (res.status === 401) return false;
  if (!res.ok) throw new Error(`The server answered ${res.status}`);
  return true;
}

interface Answer<T> {
  success?: boolean;
  data: T;
  next?: string | null;
  message?: string;
}

/** One admin call: the whole answer ({ data, next }); a wrong token signs out; any other failure throws its message. */
async function call<T>(method: string, path: string, body?: unknown): Promise<Answer<T>> {
  const res = await fetch('/v1/admin' + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const out = (await res.json().catch(() => ({}))) as Answer<T>;
  if (res.status === 401) {
    setToken('');
    throw new AuthError(out.message || 'Wrong admin token');
  }
  if (!res.ok || out.success === false) throw new Error(out.message || `Request failed (${res.status})`);
  return out;
}

export const get = <T>(path: string) => call<T>('GET', path).then((r) => r.data);
/** a list read in pages: the rows and the cursor for the next page (null at the end) */
export const page = <T>(path: string) => call<T[]>('GET', path).then((r) => ({ rows: r.data, next: r.next ?? null }));
export const send = <T = unknown>(method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown) => call<T>(method, path, body).then((r) => r.data);

/** Copy text; navigator.clipboard only exists on https and localhost, so plain http falls back to execCommand. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through */
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}
