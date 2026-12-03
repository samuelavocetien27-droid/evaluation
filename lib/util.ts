import crypto from 'node:crypto';

export class Refus extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}
export const token = () => crypto.randomBytes(32).toString('base64url');
export const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export function hashPassword(p: string) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(p, salt, 64).toString('hex')}`;
}
export function checkPassword(p: string, stored: string) {
  const [salt, h] = stored.split(':');
  return crypto.timingSafeEqual(Buffer.from(h, 'hex'), crypto.scryptSync(p, salt, 64));
}

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // sans 0/O, 1/I/L
export function newCode() {
  const bloc = () => Array.from({ length: 4 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
  return `CJLE-${bloc()}-${bloc()}`;
}

export const normName = (s: string) =>
  String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim();
