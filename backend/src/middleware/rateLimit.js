const buckets = new Map();
const MAX_KEYS = 5000;

function cleanup(now) {
  if (buckets.size < MAX_KEYS) return;
  for (const [k, entry] of buckets.entries()) {
    if (entry.resetAt <= now) buckets.delete(k);
  }
}

export function createRateLimiter({
  scope,
  windowMs,
  max,
  keyFn = (req) => req.ip || req.socket?.remoteAddress || 'unknown',
  message = 'Terlalu banyak percobaan. Silakan coba lagi beberapa saat lagi.'
}) {
  return (req, res, next) => {
    const now = Date.now();
    cleanup(now);

    const rawKey = String(keyFn(req) || 'unknown').slice(0, 160);
    const key = `${scope}:${rawKey}`;
    let entry = buckets.get(key);

    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(key, entry);
    }

    entry.count += 1;
    if (entry.count > max) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({ error: message });
    }
    return next();
  };
}