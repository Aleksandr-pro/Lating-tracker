/**
 * Аккаунты директора и завуча: пароли, сессии, журнал действий.
 *
 * Пароли хранятся как PBKDF2-SHA256 (100 000 итераций, случайная соль).
 * Сессии — случайный токен в таблице sessions, живут 30 дней.
 */

import type { D1Database } from './lib';

const ITERATIONS = 100_000;
const SESSION_DAYS = 30;

export interface AccountRow {
  id: number;
  login: string;
  name: string;
  role: string;
  password_hash: string;
  created_at: string;
  last_login_at: string | null;
}

export interface Account {
  id: number;
  login: string;
  name: string;
  role: 'director' | 'staff';
  createdAt: string;
  lastLoginAt: string | null;
}

export function toAccount(row: AccountRow): Account {
  return {
    id: row.id,
    login: row.login,
    name: row.name,
    role: row.role === 'director' ? 'director' : 'staff',
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at,
  };
}

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(hex.length / 2));
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function contentSalt(): string {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
}

/** PBKDF2-SHA256 → строка «соль:хеш» (hex). */
export async function hashPassword(password: string, salt = contentSalt()): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: hexToBytes(salt) as unknown as BufferSource, iterations: ITERATIONS, hash: 'SHA-256' },
    key,
    256,
  );
  return `${salt}:${bytesToHex(new Uint8Array(bits))}`;
}

/** Сравнение без утечки времени: побайтово по всей длине. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt] = (stored || '').split(':');
  if (!salt) return false;
  const candidate = await hashPassword(password, salt);
  return safeEqual(candidate, stored);
}

export function newToken(): string {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
}

/** Логин: латиница/цифры/точка-дефис-подчёркивание, 3–32 символа. */
export function normalizeLogin(input: string): string {
  return (input || '').trim().toLowerCase().replace(/\s+/g, '');
}

export function isValidLogin(login: string): boolean {
  return /^[a-z0-9._-]{3,32}$/.test(login);
}

export function isValidPassword(password: string): boolean {
  return typeof password === 'string' && password.length >= 6 && password.length <= 100;
}

export async function countAccounts(db: D1Database): Promise<number> {
  const row = await db.prepare('SELECT COUNT(*) AS n FROM accounts').first<{ n: number }>();
  return Number(row?.n || 0);
}

export async function findAccountByLogin(db: D1Database, login: string): Promise<AccountRow | null> {
  try {
    return await db.prepare('SELECT * FROM accounts WHERE login = ?').bind(login).first<AccountRow>();
  } catch {
    return null;
  }
}

export interface SessionAccount extends Account {
  token: string;
}

/** Аккаунт по токену сессии (null — токен неизвестен или истёк). */
export async function accountByToken(db: D1Database, token: string): Promise<Account | null> {
  if (!token) return null;
  try {
    const row = await db
      .prepare(
        `SELECT a.*, s.expires_at
           FROM sessions s JOIN accounts a ON a.id = s.account_id
          WHERE s.token = ?`,
      )
      .bind(token)
      .first<AccountRow & { expires_at: string }>();
    if (!row) return null;
    if (row.expires_at < new Date().toISOString()) {
      await db.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
      return null;
    }
    return toAccount(row);
  } catch {
    return null;
  }
}

export async function createSession(db: D1Database, accountId: number): Promise<{ token: string; expiresAt: string }> {
  const token = newToken();
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  await db
    .prepare('INSERT INTO sessions (token, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .bind(token, accountId, now.toISOString(), expires.toISOString())
    .run();
  return { token, expiresAt: expires.toISOString() };
}

export async function deleteSession(db: D1Database, token: string): Promise<void> {
  if (!token) return;
  await db.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
}

export async function touchLogin(db: D1Database, accountId: number): Promise<void> {
  await db.prepare('UPDATE accounts SET last_login_at = ? WHERE id = ?').bind(new Date().toISOString(), accountId).run();
}

/** Токен из заголовка Authorization: Bearer … либо из ?token= (для скачивания CSV). */
export function tokenFromRequest(request: Request): string {
  const header = request.headers.get('authorization') || '';
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (m) return m[1].trim();
  try {
    return new URL(request.url).searchParams.get('token') || '';
  } catch {
    return '';
  }
}

/** Запись в журнал действий (ошибки не ломают основной запрос). */
export async function writeAudit(
  db: D1Database,
  account: Account | null,
  action: string,
  target?: string | null,
  details?: unknown,
): Promise<void> {
  try {
    await db
      .prepare(
        'INSERT INTO audit_log (account_id, account_name, action, target, details, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .bind(
        account?.id ?? null,
        account?.name ?? null,
        action,
        target ?? null,
        details === undefined ? null : typeof details === 'string' ? details : JSON.stringify(details),
        new Date().toISOString(),
      )
      .run();
  } catch {
    /* журнал не должен ломать правку */
  }
}
