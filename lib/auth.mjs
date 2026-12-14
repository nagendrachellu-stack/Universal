import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

let cachedSecret = null;

/**
 * Resolve the HMAC signing secret from environment variables or a runtime-generated
 * key file (never hardcoded in source control).
 */
export function getTokenSecret() {
  if (process.env.TOKEN_SECRET && process.env.TOKEN_SECRET.trim().length >= 16) {
    return process.env.TOKEN_SECRET.trim();
  }
  if (cachedSecret) return cachedSecret;

  const candidatePaths = process.env.VERCEL
    ? ['/tmp/.ue_runtime_secret']
    : [path.join(ROOT_DIR, '.runtime_secret'), '/tmp/.ue_runtime_secret'];

  for (const filePath of candidatePaths) {
    try {
      if (fs.existsSync(filePath)) {
        const existing = fs.readFileSync(filePath, 'utf8').trim();
        if (existing.length >= 32) {
          cachedSecret = existing;
          return cachedSecret;
        }
      }
    } catch {
      // Ignore unreadable candidates and try generating below
    }
  }

  const generated = crypto.randomBytes(32).toString('hex');
  for (const filePath of candidatePaths) {
    try {
      fs.writeFileSync(filePath, generated, { mode: 0o600 });
      cachedSecret = generated;
      return cachedSecret;
    } catch {
      // Try next writable location
    }
  }

  cachedSecret = generated;
  return cachedSecret;
}

/**
 * Returns true when TOKEN_SECRET is explicitly supplied via environment variables.
 */
export function isUsingEnvSecret() {
  return Boolean(process.env.TOKEN_SECRET && process.env.TOKEN_SECRET.trim().length >= 16);
}

/**
 * Hash a password using per-user random salt and scrypt.
 */
export function hashPassword(password) {
  const pw = String(password || '');
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(pw, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

/**
 * Verify a password against salted scrypt or legacy SHA-256 hashes using timing-safe comparison.
 */
export function verifyPassword(password, storedHash) {
  const pw = String(password || '');
  const stored = String(storedHash || '');
  if (!pw || !stored) return { valid: false, needsRehash: false };

  if (stored.startsWith('scrypt$')) {
    const parts = stored.split('$');
    if (parts.length !== 3) return { valid: false, needsRehash: false };
    const [, salt, hexHash] = parts;
    const expectedBuf = Buffer.from(hexHash, 'hex');
    const actualBuf = crypto.scryptSync(pw, salt, 64);
    if (expectedBuf.length !== actualBuf.length) return { valid: false, needsRehash: false };
    return { valid: crypto.timingSafeEqual(expectedBuf, actualBuf), needsRehash: false };
  }

  // Backward-compatible verification for legacy unsalted SHA-256 hashes in existing DB
  if (/^[a-f0-9]{64}$/i.test(stored)) {
    const legacyDigest = crypto.createHash('sha256').update(pw).digest();
    const expectedBuf = Buffer.from(stored, 'hex');
    if (expectedBuf.length !== legacyDigest.length) return { valid: false, needsRehash: false };
    const valid = crypto.timingSafeEqual(expectedBuf, legacyDigest);
    return { valid, needsRehash: valid };
  }

  return { valid: false, needsRehash: false };
}

/**
 * Issue a signed, expiring Bearer token containing user identity & role.
 */
export function signToken(user, ttlSeconds = 12 * 3600) {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    id: user.id,
    username: user.username,
    full_name: user.full_name,
    role: user.role === 'ADMIN' ? 'ADMIN' : 'STAFF',
    iat: now,
    exp: now + ttlSeconds
  };
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', getTokenSecret()).update(data).digest('base64url');
  return `${data}.${sig}`;
}

/**
 * Verify a Bearer token signature and expiration timestamp.
 */
export function verifyToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [data, sig] = parts;

  const expectedSig = crypto.createHmac('sha256', getTokenSecret()).update(data).digest('base64url');
  const actualBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    const now = Math.floor(Date.now() / 1000);
    if (!parsed || !parsed.username || (parsed.exp && parsed.exp < now)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
