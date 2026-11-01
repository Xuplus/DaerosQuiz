import { randomBytes } from 'crypto';
import type { DB } from './index';

export type MediaExt = 'jpg' | 'png' | 'webp' | 'gif';

/**
 * Identify an image by its magic bytes — never trust the Content-Type header
 * or file name. SVG is deliberately unsupported (it can carry scripts).
 */
export function sniffImage(buf: Buffer): MediaExt | undefined {
  if (buf.length < 12) return undefined;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  const head6 = buf.subarray(0, 6).toString('latin1');
  if (head6 === 'GIF87a' || head6 === 'GIF89a') return 'gif';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return undefined;
}

export function mediaRepo(db: DB) {
  return {
    /** Registers a new file and returns its ref (`<id>.<ext>`); the caller writes the bytes. */
    create(ownerId: number, ext: MediaExt, bytes: number): string {
      const id = randomBytes(16).toString('hex');
      db.prepare('INSERT INTO media (id, ext, owner_id, bytes, created_at) VALUES (?, ?, ?, ?, ?)').run(
        id,
        ext,
        ownerId,
        bytes,
        Date.now(),
      );
      return `${id}.${ext}`;
    },
    remove(ref: string): void {
      db.prepare('DELETE FROM media WHERE id = ?').run(ref.split('.')[0]);
    },
    usage(ownerId: number): { bytes: number; files: number } {
      return db
        .prepare('SELECT COALESCE(SUM(bytes), 0) AS bytes, COUNT(*) AS files FROM media WHERE owner_id = ?')
        .get(ownerId) as { bytes: number; files: number };
    },
    /** Refs from the list that don't exist. */
    missing(refs: string[]): string[] {
      const stmt = db.prepare('SELECT 1 FROM media WHERE id = ? AND ext = ?');
      return refs.filter((r) => {
        const [id, ext] = r.split('.');
        return !stmt.get(id, ext);
      });
    },
  };
}

export type MediaRepo = ReturnType<typeof mediaRepo>;
