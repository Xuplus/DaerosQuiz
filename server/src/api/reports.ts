import { Router, type Request, type Response } from 'express';
import type { GameReport, GameReportResponse, GameSummary, GamesResponse } from '../../../shared/api';
import type { DB } from '../db';
import type { ResultsRepo } from '../db/results';
import { audit } from '../db/users';
import { fail, requireUser } from '../auth/middleware';

type Lang = 'en' | 'es';
type Cell = string | number | null;

// CSV headers and labels (the browser's UI language picks them).
const L = {
  en: {
    players: ['Rank', 'Player', 'Score', 'Correct', 'Answered', 'Avg time (ms)'],
    questions: ['#', 'Question', 'Type', 'Points', 'Answered', 'Correct', 'Partly correct', '% correct', 'Avg time (ms)', 'Avg points'],
    answers: ['Rank', 'Player', '#', 'Question', 'Answer', 'Result', 'Points', 'Time (ms)'],
    true: 'True',
    forgotten: (rank: number) => `Player ${rank}`,
    false: 'False',
    right: 'correct',
    partial: 'partly correct',
    wrong: 'wrong',
  },
  es: {
    players: ['Puesto', 'Jugador', 'Puntos', 'Aciertos', 'Respondidas', 'Tiempo medio (ms)'],
    questions: ['#', 'Pregunta', 'Tipo', 'Puntos', 'Respuestas', 'Aciertos', 'Aciertos parciales', '% aciertos', 'Tiempo medio (ms)', 'Puntos medios'],
    answers: ['Puesto', 'Jugador', '#', 'Pregunta', 'Respuesta', 'Resultado', 'Puntos', 'Tiempo (ms)'],
    true: 'Verdadero',
    forgotten: (rank: number) => `Jugador ${rank}`,
    false: 'Falso',
    right: 'correcta',
    partial: 'parcial',
    wrong: 'incorrecta',
  },
} as const;

/**
 * One CSV cell. Text that a spreadsheet would run as a formula (=, +, -, @ …)
 * gets a leading apostrophe: player names are untrusted.
 */
function cell(v: Cell, sep: string): string {
  if (v === null) return '';
  if (typeof v === 'number') return String(v);
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return s.includes(sep) || /["\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

/** UTF-8 with a BOM so Excel reads accents; CRLF line ends. */
const csv = (rows: (readonly Cell[])[], sep: string) => '﻿' + rows.map((r) => r.map((v) => cell(v, sep)).join(sep)).join('\r\n') + '\r\n';

const slug = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'game';

const pct = (n: number, of: number) => (of ? Math.round((100 * n) / of) : null);

export function reportRoutes(deps: { db: DB; results: ResultsRepo }) {
  const { db, results } = deps;
  const r = Router();
  r.use(requireUser());

  /** Load :id if the user hosted it (or is admin). Others get a 404, not a hint that it exists. */
  function load(req: Request, res: Response): GameSummary | undefined {
    const game = results.summary(Number(req.params.id));
    if (!game || (game.hostId !== req.user!.id && req.user!.role !== 'admin')) return void fail(res, 404, 'not_found');
    return game;
  }

  // ?scope=all (admins: everyone's games), ?q=search
  r.get('/', (req, res) => {
    const all = req.query.scope === 'all' && req.user!.role === 'admin';
    const search = typeof req.query.q === 'string' ? req.query.q.slice(0, 100) : undefined;
    const out: GamesResponse = { ok: true, games: results.list({ hostId: all ? undefined : req.user!.id, search }) };
    res.json(out);
  });

  r.get('/:id', (req, res) => {
    const game = load(req, res);
    if (!game) return;
    const out: GameReportResponse = { ok: true, report: results.report(game.id)! };
    res.json(out);
  });

  // ?kind=players|questions|answers &sep=comma|semicolon &lang=en|es
  r.get('/:id/csv', (req, res) => {
    const game = load(req, res);
    if (!game) return;
    const kind = req.query.kind === 'questions' || req.query.kind === 'answers' ? req.query.kind : 'players';
    // Spreadsheets in Spanish locales expect ';' (',' is their decimal mark).
    const sep = req.query.sep === 'semicolon' ? ';' : ',';
    const t = L[(req.query.lang === 'es' ? 'es' : 'en') as Lang];
    const report = results.report(game.id)!;
    const rows = csvRows(report, kind, t, game.id);
    const date = new Date(game.endedAt).toISOString().slice(0, 10);
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="daerosquiz-${slug(game.title)}-${date}-${kind}.csv"`);
    res.set('Cache-Control', 'no-store');
    res.send(csv(rows, sep));
  });

  function csvRows(report: GameReport, kind: 'players' | 'questions' | 'answers', t: (typeof L)[Lang], id: number): (readonly Cell[])[] {
    if (kind === 'players') {
      return [t.players, ...report.players.map((p) => [p.rank, p.name || t.forgotten(p.rank), p.score, p.correctCount, p.answered, p.avgResponseMs])];
    }
    if (kind === 'questions') {
      return [
        t.questions,
        ...report.questions
          .filter((q) => q.played)
          .map((q) => [q.index + 1, q.prompt, q.type, q.points, q.answered, q.correct, q.partial, pct(q.correct, q.answered), q.avgResponseMs, q.avgPoints]),
      ];
    }
    const label = (qi: number, key: string) => {
      const q = report.questions[qi];
      if (q?.type === 'true_false') return key === 'true' ? t.true : t.false;
      return q?.options.find((o) => o.key === key)?.text || key;
    };
    return [
      t.answers,
      ...results.answerRows(id).map((a) => [
        a.rank,
        a.name || t.forgotten(a.rank),
        a.question_index + 1,
        report.questions[a.question_index]?.prompt ?? '',
        (JSON.parse(a.answer_json) as string[]).map((k) => label(a.question_index, k)).join(' | '),
        a.fraction >= 1 ? t.right : a.fraction > 0 ? t.partial : t.wrong,
        a.points,
        a.response_ms,
      ]),
    ];
  }

  // Deleting a report also deletes the players' names and answers in it.
  r.delete('/:id', (req, res) => {
    const game = load(req, res);
    if (!game) return;
    results.delete(game.id);
    audit(db, req.user!.id, 'game.delete', { type: 'game', id: game.id }, { title: game.title, hostId: game.hostId, players: game.playerCount });
    res.json({ ok: true });
  });

  return r;
}
