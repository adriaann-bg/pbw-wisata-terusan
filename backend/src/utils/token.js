import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { getTicketHmacSecret } from '../config/env.js';
import { isValidUuid } from './security.js';

const SIG_HEX_REGEX = /^[0-9a-f]{32}$/;

export function generateTokenizedTicketToken() {
  const rawUuid = uuidv4();
  const signature = crypto
    .createHmac('sha256', getTicketHmacSecret())
    .update(rawUuid)
    .digest('hex')
    .slice(0, 32);
  const publicToken = `${rawUuid}.${signature}`;
  const tokenHash = hashToken(publicToken);
  return { publicToken, tokenHash };
}

export function verifyTokenSignature(publicToken) {
  if (typeof publicToken !== 'string') return false;
  const parts = publicToken.split('.');
  if (parts.length !== 2) return false;
  const [rawUuid, signature] = parts;
  if (!isValidUuid(rawUuid) || !SIG_HEX_REGEX.test(signature)) return false;

  const expected = crypto
    .createHmac('sha256', getTicketHmacSecret())
    .update(rawUuid)
    .digest('hex')
    .slice(0, 32);
  const sigBuf = Buffer.from(signature, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

export function hashToken(publicToken) {
  return crypto.createHash('sha256').update(String(publicToken)).digest('hex');
}