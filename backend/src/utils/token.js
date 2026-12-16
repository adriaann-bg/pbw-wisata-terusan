import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';

const HMAC_SECRET = process.env.TICKET_HMAC_SECRET || 'dev-hmac-secret-change-in-prod';

/**
 * Menghasilkan Tokenized Link (UUIDv4 + HMAC-SHA256) sehingga ID asli tidak pernah terekspos di URL.
 */
export function generateTokenizedTicketToken() {
  const rawUuid = uuidv4();
  const signature = crypto
    .createHmac('sha256', HMAC_SECRET)
    .update(rawUuid)
    .digest('hex')
    .slice(0, 32);
  const publicToken = `${rawUuid}.${signature}`;
  const tokenHash = hashToken(publicToken);
  return { publicToken, tokenHash };
}

export function verifyTokenSignature(publicToken) {
  if (!publicToken || !publicToken.includes('.')) return false;
  const [rawUuid, signature] = publicToken.split('.');
  if (!rawUuid || !signature) return false;
  const expected = crypto
    .createHmac('sha256', HMAC_SECRET)
    .update(rawUuid)
    .digest('hex')
    .slice(0, 32);
  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

export function hashToken(publicToken) {
  return crypto.createHash('sha256').update(publicToken).digest('hex');
}
