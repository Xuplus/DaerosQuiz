import { mkdirSync, writeFileSync } from 'fs';
import path from 'path';
import express, { Router } from 'express';
import type { MediaUploadResponse } from '../../../shared/api';
import { sniffImage, type MediaRepo } from '../db/media';
import { fail, requireUser } from '../auth/middleware';
import { RateLimiter } from '../auth/rateLimit';

/**
 * The browser resizes images (max 1600 px, WebP/JPEG) before upload, so real
 * uploads are a few hundred KB; GIFs are sent as-is to keep animation.
 */
export const MAX_UPLOAD_BYTES = 2.5 * 1024 * 1024;
/** Per-host storage quota (admins are exempt). */
export const MEDIA_QUOTA_BYTES = 200 * 1024 * 1024;

export function mediaRoutes(deps: { media: MediaRepo; mediaDir: string }) {
  const { media, mediaDir } = deps;
  mkdirSync(mediaDir, { recursive: true });
  const r = Router();
  const uploadsByUser = new RateLimiter(60, 10 * 60_000);

  // POST /api/media with the raw image bytes as the body. The type is decided
  // by sniffing the bytes, not by the Content-Type header.
  r.post('/', requireUser(), express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }), (req, res) => {
    const user = req.user!;
    if (!uploadsByUser.take(`u:${user.id}`)) return fail(res, 429, 'rate_limited');
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || buf.length === 0) return fail(res, 400, 'bad_request');
    const ext = sniffImage(buf);
    if (!ext) return fail(res, 415, 'unsupported_media');
    if (user.role !== 'admin' && media.usage(user.id).bytes + buf.length > MEDIA_QUOTA_BYTES) {
      return fail(res, 403, 'quota_exceeded');
    }
    const ref = media.create(user.id, ext, buf.length);
    try {
      writeFileSync(path.join(mediaDir, ref), buf, { flag: 'wx' });
    } catch (e) {
      media.remove(ref);
      throw e;
    }
    const out: MediaUploadResponse = { ok: true, ref, bytes: buf.length };
    res.status(201).json(out);
  });

  return { router: r, sweep: () => uploadsByUser.sweep() };
}

/**
 * Static serving for {BASE}/media/<ref>. Public (players load images without
 * an account); refs are random 128-bit names. Files never change, so they're
 * cached for a year, and locked down so a file can only ever render as an image.
 */
export function serveMedia(mediaDir: string) {
  return express.static(mediaDir, {
    index: false,
    immutable: true,
    maxAge: '365d',
    fallthrough: false,
    setHeaders(res) {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'");
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    },
  });
}
