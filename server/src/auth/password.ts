import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'crypto';

// Node's built-in scrypt: no native dependency. Params are stored with each
// hash so they can be raised later without invalidating existing passwords.
// N=2^15 ≈ 32 MB and ~60 ms per hash — sane for a 1 GB VPS.
const N = 1 << 15;
const R = 8;
const P = 1;
const KEYLEN = 32;
const MAXMEM = 64 * 1024 * 1024;

function scrypt(password: string, salt: Buffer, keylen: number, opts: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scryptCb(password.normalize('NFKC'), salt, keylen, opts, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

/** Returns `scrypt$N$r$p$saltB64$hashB64`. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, KEYLEN, { N, r: R, p: P, maxmem: MAXMEM });
  return ['scrypt', N, R, P, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, saltB64, hashB64] = stored.split('$');
  if (alg !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64');
  const key = await scrypt(password, Buffer.from(saltB64, 'base64'), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: MAXMEM,
  });
  return timingSafeEqual(key, expected);
}

/**
 * A hash of a random password, verified against when the email doesn't exist,
 * so login takes the same time either way (no user enumeration by timing).
 */
export const DUMMY_HASH_PROMISE = hashPassword(randomBytes(16).toString('hex'));

/** Readable temporary password for admin resets, e.g. "tide-7342-maple-0915". */
export function tempPassword(): string {
  const words = ['amber', 'birch', 'cedar', 'delta', 'ember', 'flint', 'grove', 'harbor', 'iris', 'juniper',
    'kite', 'lumen', 'maple', 'nova', 'orbit', 'pebble', 'quartz', 'river', 'sage', 'tide', 'umber', 'vale',
    'willow', 'zephyr'];
  const pick = () => words[randomBytes(1)[0] % words.length];
  const digits = () => String(randomBytes(2).readUInt16BE(0) % 10000).padStart(4, '0');
  return `${pick()}-${digits()}-${pick()}-${digits()}`;
}
