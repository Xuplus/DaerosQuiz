import { Router, type Request, type Response } from 'express';
import type { QuizFull, QuizListResponse, QuizResponse, SaveQuizResponse } from '../../../shared/api';
import type { Question } from '../../../shared/questionTypes';
import {
  DEFAULT_SETTINGS,
  createQuizSchema,
  quizExportSchema,
  saveQuizSchema,
  type QuizDoc,
} from '../../../shared/schemas/quiz';
import type { DB } from '../db';
import type { MediaRepo } from '../db/media';
import { mediaRefsOf, type QuizzesRepo, type StoredQuiz } from '../db/quizzes';
import { audit, auditOnce, type User } from '../db/users';
import { fail, parseBody, requireUser } from '../auth/middleware';

/** Non-admin hosts can keep this many (non-deleted) quizzes. */
const MAX_QUIZZES_PER_HOST = 300;

const canEdit = (quiz: StoredQuiz, user: User) => quiz.ownerId === user.id || user.role === 'admin';

function toFull(quiz: StoredQuiz, user: User): QuizFull {
  const { doc, ...meta } = quiz;
  return { ...meta, canEdit: canEdit(quiz, user), doc };
}

/** Imported quizzes may reference images that don't exist here — drop those refs. */
function stripMissingMedia(doc: QuizDoc, missing: Set<string>): QuizDoc {
  const keep = (ref: string | null) => (ref && !missing.has(ref) ? ref : null);
  const questions = doc.questions.map((q): Question => {
    const image = keep(q.image);
    if (!('options' in q)) return { ...q, image };
    return { ...q, image, options: q.options.map((o) => ({ ...o, image: keep(o.image) })) } as Question;
  });
  return { ...doc, questions };
}

export function quizRoutes(deps: { db: DB; quizzes: QuizzesRepo; media: MediaRepo }) {
  const { db, quizzes, media } = deps;
  const r = Router();
  r.use(requireUser());

  function overQuota(user: User): boolean {
    return user.role !== 'admin' && quizzes.list({ ownerId: user.id }).length >= MAX_QUIZZES_PER_HOST;
  }

  /** Load :id, replying 404 if it doesn't exist (or 403 when `edit` and not allowed). */
  function load(req: Request, res: Response, edit = false): StoredQuiz | undefined {
    const quiz = quizzes.get(Number(req.params.id));
    if (!quiz) return void fail(res, 404, 'not_found');
    if (edit && !canEdit(quiz, req.user!)) return void fail(res, 403, 'forbidden');
    return quiz;
  }

  function sendQuiz(res: Response, id: number, user: User, status = 200): void {
    const out: QuizResponse = { ok: true, quiz: toFull(quizzes.get(id)!, user) };
    res.status(status).json(out);
  }

  // ?scope=mine (default) | library, ?q=search
  r.get('/', (req, res) => {
    const search = typeof req.query.q === 'string' ? req.query.q.slice(0, 100) : undefined;
    const ownerId = req.query.scope === 'library' ? undefined : req.user!.id;
    const out: QuizListResponse = { ok: true, quizzes: quizzes.list({ ownerId, search }) };
    res.json(out);
  });

  r.post('/', (req, res) => {
    const body = parseBody(createQuizSchema, req, res);
    if (!body) return;
    if (overQuota(req.user!)) return fail(res, 403, 'quota_exceeded');
    const id = quizzes.create(req.user!.id, {
      title: body.title ?? '',
      description: '',
      language: body.language ?? 'en',
      settings: DEFAULT_SETTINGS,
      questions: [],
    });
    sendQuiz(res, id, req.user!, 201);
  });

  r.post('/import', (req, res) => {
    const body = parseBody(quizExportSchema, req, res);
    if (!body) return;
    if (overQuota(req.user!)) return fail(res, 403, 'quota_exceeded');
    const doc = stripMissingMedia(body.quiz, new Set(media.missing(mediaRefsOf(body.quiz))));
    sendQuiz(res, quizzes.create(req.user!.id, doc), req.user!, 201);
  });

  r.get('/:id', (req, res) => {
    const quiz = load(req, res);
    if (quiz) sendQuiz(res, quiz.id, req.user!);
  });

  r.put('/:id', (req, res) => {
    const body = parseBody(saveQuizSchema, req, res);
    const quiz = body && load(req, res, true);
    if (!body || !quiz) return;
    // Refs must point at real uploads (the editor only produces those).
    if (media.missing(mediaRefsOf(body.doc)).length) return fail(res, 400, 'bad_request', ['media']);
    const saved = quizzes.save(quiz.id, body.doc, body.revision);
    if (saved === 'conflict') return fail(res, 409, 'conflict');
    // An admin editing someone else's quiz is logged (once per sitting, not per autosave).
    if (quiz.ownerId !== req.user!.id) auditOnce(db, req.user!.id, 'quiz.edit', { type: 'quiz', id: quiz.id }, 30 * 60_000);
    const out: SaveQuizResponse = { ok: true, ...saved };
    res.json(out);
  });

  // Copy any library quiz into my quizzes (the original's images are shared, not copied).
  r.post('/:id/duplicate', (req, res) => {
    const quiz = load(req, res);
    if (!quiz) return;
    if (overQuota(req.user!)) return fail(res, 403, 'quota_exceeded');
    const title = `${quiz.doc.title || 'Quiz'} (copy)`.slice(0, 120);
    sendQuiz(res, quizzes.create(req.user!.id, { ...quiz.doc, title }), req.user!, 201);
  });

  r.delete('/:id', (req, res) => {
    const quiz = load(req, res, true);
    if (!quiz) return;
    quizzes.softDelete(quiz.id);
    // Deleted quizzes are kept (soft delete) so an admin can restore them.
    audit(db, req.user!.id, 'quiz.delete', { type: 'quiz', id: quiz.id }, { owner: quiz.ownerId });
    res.json({ ok: true });
  });

  return r;
}
