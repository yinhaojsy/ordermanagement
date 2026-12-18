const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 6;

/** @type {Map<string, { failures: number[], lockedUntil: number | null }>} */
const buckets = new Map();

export function getClientIp(req) {
  const raw = req.ip || req.socket?.remoteAddress || "";
  const ip = String(raw).replace(/^::ffff:/, "").trim();
  return ip || "unknown";
}

function prune(bucket, now) {
  bucket.failures = bucket.failures.filter((at) => now - at < WINDOW_MS);
  if (bucket.lockedUntil && now >= bucket.lockedUntil) {
    bucket.lockedUntil = null;
    bucket.failures = [];
  }
}

export function getIpLoginBlock(ip) {
  const bucket = buckets.get(ip);
  if (!bucket) return null;
  const now = Date.now();
  prune(bucket, now);
  if (!bucket.lockedUntil) {
    if (bucket.failures.length === 0) buckets.delete(ip);
    return null;
  }
  const retryAfterSeconds = Math.max(1, Math.ceil((bucket.lockedUntil - now) / 1000));
  return {
    retryAfterSeconds,
    retryAfterMinutes: Math.max(1, Math.ceil(retryAfterSeconds / 60)),
  };
}

/** Counts a failed login. The attempt that reaches 6 stays a normal failure; later ones are blocked. */
export function recordIpLoginFailure(ip) {
  const now = Date.now();
  let bucket = buckets.get(ip);
  if (!bucket) {
    bucket = { failures: [], lockedUntil: null };
    buckets.set(ip, bucket);
  }
  prune(bucket, now);
  if (bucket.lockedUntil) {
    const retryAfterSeconds = Math.max(1, Math.ceil((bucket.lockedUntil - now) / 1000));
    return {
      blocked: true,
      retryAfterSeconds,
      retryAfterMinutes: Math.max(1, Math.ceil(retryAfterSeconds / 60)),
    };
  }

  bucket.failures.push(now);
  if (bucket.failures.length >= MAX_FAILURES) {
    bucket.lockedUntil = now + WINDOW_MS;
    bucket.failures = [];
    console.warn(
      `[auth] Too many failed logins from ${ip}. Further failures blocked until ${new Date(bucket.lockedUntil).toISOString()}`,
    );
  }
  return { blocked: false };
}

/** Clears the failure count. A lock that is already active stays in place. */
export function clearIpLoginFailures(ip) {
  const bucket = buckets.get(ip);
  if (!bucket || bucket.lockedUntil) return;
  buckets.delete(ip);
}
