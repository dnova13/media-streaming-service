/** contracts/chat-protocol 의 TypeScript 타입 */
export const VERSION = 1;
export const MAX_TEXT_LENGTH = 300;
export const MAX_ROOMS_PER_CONN = 5;
export const MAX_BATCH_SIZE = 100;
export const ROOM_PATTERN = /^ch_[A-Za-z0-9_-]{1,64}$/;

export type ErrorCode =
  | 'BAD_REQUEST' | 'UNAUTHORIZED' | 'FORBIDDEN' | 'NOT_JOINED'
  | 'RATE_LIMITED' | 'SLOW_MODE' | 'BANNED' | 'INTERNAL';

export interface Envelope<T = unknown> {
  v: number;
  type: string;
  id?: string;
  ref?: string;
  ts?: number;
  room?: string;
  data?: T;
}

export interface ChatMessage {
  id: string;
  room: string;
  userId: string;
  name: string;
  text: string;
  ts: number;
}

export interface SystemData {
  code: 'BAN' | 'UNBAN' | 'SLOW_MODE' | 'CLEAR' | 'DELETE';
  userId?: string;
  seconds?: number;
  messageId?: string;
}

export function encode(type: string, opts: { room?: string; ref?: string; data?: unknown } = {}): string {
  const env: Envelope = { v: VERSION, type, ts: Date.now() };
  if (opts.ref) env.ref = opts.ref;
  if (opts.room) env.room = opts.room;
  if (opts.data !== undefined) env.data = opts.data;
  return JSON.stringify(env);
}

export function errorFrame(ref: string | undefined, code: ErrorCode, message: string): string {
  return encode('error', { ref, data: { code, message } });
}

/** 앞뒤 공백 제거 후 1~300자(코드 포인트 기준)인지 확인 */
export function normalizeText(s: unknown): string | null {
  if (typeof s !== 'string') return null;
  const t = s.trim();
  const n = [...t].length;
  return n >= 1 && n <= MAX_TEXT_LENGTH ? t : null;
}
