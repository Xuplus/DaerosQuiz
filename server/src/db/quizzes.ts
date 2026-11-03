import type { QuizSummary, QuizVisibility } from '../../../shared/api';
import { imagesOf, schemaVersion, type Question, type QuestionType } from '../../../shared/questionTypes';
import { DEFAULT_SETTINGS, quizSettingsSchema, type QuizDoc } from '../../../shared/schemas/quiz';
import type { DB } from './index';

interface QuizRow {
  id: number;
  owner_id: number;
  owner_name: string;
  title: string;
  description: string;
  language: 'en' | 'es';
  settings_json: string;
  visibility: QuizVisibility;
  revision: number;
  created_at: number;
  updated_at: number;
}

interface QuestionRow {
  type: QuestionType;
  schema_version: number;
  data_json: string;
}

export interface StoredQuiz {
  id: number;
  ownerId: number;
  ownerName: string;
  /** Private = only the owner and admins see it. */
  visibility: QuizVisibility;
  revision: number;
  createdAt: number;
  updatedAt: number;
  doc: QuizDoc;
}

/**
 * Rows are validated on write, so reading trusts them. If a question type's
 * shape ever changes, bump its schemaVersion and upgrade older rows here.
 */
function loadQuestion(row: QuestionRow): Question {
  const data = JSON.parse(row.data_json) as Question;
  if (row.schema_version !== schemaVersion(row.type)) {
    throw new Error(`no upgrader for ${row.type} v${row.schema_version}`);
  }
  return data;
}

/** Private quizzes are for their owner and admins; to anyone else they don't exist. */
export const canSee = (quiz: StoredQuiz, user: { id: number; role: string }) =>
  quiz.visibility === 'public' || quiz.ownerId === user.id || user.role === 'admin';

/** Every image a quiz references (question images and those inside options / items). */
export function mediaRefsOf(doc: QuizDoc): string[] {
  return [...new Set(doc.questions.flatMap(imagesOf))];
}

export function quizzesRepo(db: DB) {
  const selectQuiz = `SELECT q.*, u.display_name AS owner_name FROM quizzes q JOIN users u ON u.id = q.owner_id`;

  const insertQuestions = (quizId: number, questions: Question[]) => {
    const stmt = db.prepare(
      'INSERT INTO questions (quiz_id, id, position, type, schema_version, data_json) VALUES (?, ?, ?, ?, ?, ?)',
    );
    questions.forEach((q, i) => stmt.run(quizId, q.id, i, q.type, schemaVersion(q.type), JSON.stringify(q)));
  };

  return {
    get(id: number): StoredQuiz | undefined {
      const row = db.prepare<[number], QuizRow>(`${selectQuiz} WHERE q.id = ? AND q.deleted_at IS NULL`).get(id);
      if (!row) return undefined;
      const questions = db
        .prepare<[number], QuestionRow>('SELECT type, schema_version, data_json FROM questions WHERE quiz_id = ? ORDER BY position')
        .all(id)
        .map(loadQuestion);
      // Settings parse fills any keys added since the quiz was last saved.
      const settings = quizSettingsSchema.parse({ ...DEFAULT_SETTINGS, ...JSON.parse(row.settings_json) });
      return {
        id: row.id,
        ownerId: row.owner_id,
        ownerName: row.owner_name,
        visibility: row.visibility === 'private' ? 'private' : 'public',
        revision: row.revision,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        doc: { title: row.title, description: row.description, language: row.language, settings, questions },
      };
    },

    /**
     * ownerId set = "My quizzes"; unset = the whole library. Newest first.
     * `viewerId` hides other people's private quizzes (unset = see all: admins).
     * `deleted` lists the soft-deleted ones instead (admin), newest deletion first.
     */
    list(opts: { ownerId?: number; viewerId?: number; search?: string; deleted?: boolean } = {}): QuizSummary[] {
      const where = [opts.deleted ? 'q.deleted_at IS NOT NULL' : 'q.deleted_at IS NULL'];
      const params: (string | number)[] = [];
      if (opts.ownerId !== undefined) {
        where.push('q.owner_id = ?');
        params.push(opts.ownerId);
      }
      if (opts.viewerId !== undefined) {
        where.push(`(q.visibility = 'public' OR q.owner_id = ?)`);
        params.push(opts.viewerId);
      }
      const search = opts.search?.trim();
      if (search) {
        const like = `%${search.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
        where.push(`(q.title LIKE ? ESCAPE '\\' OR q.description LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\')`);
        params.push(like, like, like);
      }
      const rows = db
        .prepare(
          `SELECT q.id, q.title, q.description, q.language, q.visibility, q.owner_id, u.display_name AS owner_name, q.updated_at, q.deleted_at,
             (SELECT COUNT(*) FROM questions x WHERE x.quiz_id = q.id) AS question_count,
             (SELECT json_extract(x.data_json, '$.image') FROM questions x
                WHERE x.quiz_id = q.id AND json_extract(x.data_json, '$.image') IS NOT NULL
                ORDER BY x.position LIMIT 1) AS cover_image
           FROM quizzes q JOIN users u ON u.id = q.owner_id
           WHERE ${where.join(' AND ')}
           ORDER BY ${opts.deleted ? 'q.deleted_at' : 'q.updated_at'} DESC
           LIMIT 500`,
        )
        .all(...params) as (Omit<QuizRow, 'settings_json' | 'revision' | 'created_at'> & {
        question_count: number;
        cover_image: string | null;
        deleted_at: number | null;
      })[];
      return rows.map((r) => ({
        id: r.id,
        title: r.title,
        description: r.description,
        language: r.language,
        visibility: r.visibility === 'private' ? 'private' : 'public',
        ownerId: r.owner_id,
        ownerName: r.owner_name,
        questionCount: r.question_count,
        coverImage: r.cover_image,
        updatedAt: r.updated_at,
        deletedAt: r.deleted_at,
      }));
    },

    create(ownerId: number, doc: QuizDoc, visibility: QuizVisibility = 'public'): number {
      return db.transaction(() => {
        const now = Date.now();
        const info = db
          .prepare(
            `INSERT INTO quizzes (owner_id, title, description, language, settings_json, visibility, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(ownerId, doc.title, doc.description, doc.language, JSON.stringify(doc.settings), visibility, now, now);
        const id = Number(info.lastInsertRowid);
        insertQuestions(id, doc.questions);
        return id;
      })();
    },

    /**
     * Replace the quiz's content if `revision` still matches (optimistic
     * concurrency). Whole-document saves keep the editor simple; a quiz is
     * at most 100 small questions.
     */
    save(id: number, doc: QuizDoc, revision: number): { revision: number; updatedAt: number } | 'conflict' {
      return db.transaction(() => {
        const now = Date.now();
        const info = db
          .prepare(
            `UPDATE quizzes SET title = ?, description = ?, language = ?, settings_json = ?,
               revision = revision + 1, updated_at = ?
             WHERE id = ? AND revision = ? AND deleted_at IS NULL`,
          )
          .run(doc.title, doc.description, doc.language, JSON.stringify(doc.settings), now, id, revision);
        if (info.changes === 0) return 'conflict' as const;
        db.prepare('DELETE FROM questions WHERE quiz_id = ?').run(id);
        insertQuestions(id, doc.questions);
        return { revision: revision + 1, updatedAt: now };
      })();
    },

    /** Not part of the document, so it doesn't bump the revision (no conflict with an open editor). */
    setVisibility(id: number, visibility: QuizVisibility): void {
      db.prepare('UPDATE quizzes SET visibility = ? WHERE id = ?').run(visibility, id);
    },

    softDelete(id: number): void {
      db.prepare('UPDATE quizzes SET deleted_at = ? WHERE id = ?').run(Date.now(), id);
    },

    /** Owner and title of any quiz, deleted or not (admin actions). */
    meta(id: number): { id: number; ownerId: number; title: string; deletedAt: number | null } | undefined {
      const r = db.prepare('SELECT id, owner_id, title, deleted_at FROM quizzes WHERE id = ?').get(id) as
        | { id: number; owner_id: number; title: string; deleted_at: number | null }
        | undefined;
      return r && { id: r.id, ownerId: r.owner_id, title: r.title, deletedAt: r.deleted_at };
    },

    restore(id: number): void {
      db.prepare('UPDATE quizzes SET deleted_at = NULL WHERE id = ?').run(id);
    },

    setOwner(id: number, ownerId: number): void {
      db.prepare('UPDATE quizzes SET owner_id = ? WHERE id = ?').run(ownerId, id);
    },
  };
}

export type QuizzesRepo = ReturnType<typeof quizzesRepo>;
