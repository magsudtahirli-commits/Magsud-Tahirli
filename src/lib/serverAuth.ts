import type { AppUser } from '../types/auth';

// Session token is held strictly in JS memory (never localStorage/sessionStorage).
let inMemoryToken: string | null = null;

export class ServerAuthError extends Error {
  code: string;
  status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'ServerAuthError';
    this.code = code;
    this.status = status;
  }
}

export function getServerAuthToken(): string | null {
  return inMemoryToken;
}

export function clearServerAuthToken(): void {
  inMemoryToken = null;
}

interface AuthResponsePayload {
  token?: string;
  user?: {
    uid: string;
    email: string;
    displayName?: string | null;
    emailVerified?: boolean;
  };
  code?: string;
  error?: string;
}

async function postAuth(
  endpoint: '/api/auth/signup' | '/api/auth/login',
  body: Record<string, string>
): Promise<AppUser> {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as AuthResponsePayload;
  if (!res.ok || !data.token || !data.user) {
    throw new ServerAuthError(
      data.code || 'AUTH_FAILED',
      data.error || 'Unable to complete authentication. Please try again.',
      res.status
    );
  }
  inMemoryToken = data.token;
  return {
    uid: data.user.uid,
    email: data.user.email,
    displayName: data.user.displayName || null,
    emailVerified: Boolean(data.user.emailVerified),
    provider: 'password',
  };
}

export function serverSignup(
  email: string,
  password: string,
  displayName?: string
): Promise<AppUser> {
  const payload: Record<string, string> = { email, password };
  if (displayName && displayName.trim()) {
    payload.displayName = displayName.trim();
  }
  return postAuth('/api/auth/signup', payload);
}

export function serverLogin(email: string, password: string): Promise<AppUser> {
  return postAuth('/api/auth/login', { email, password });
}

export async function serverLogout(): Promise<void> {
  const token = inMemoryToken;
  inMemoryToken = null;
  if (!token) return;
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    // Clearing local in-memory token already ends client session.
  }
}
