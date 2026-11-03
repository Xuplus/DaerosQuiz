import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiErrorCode, SaveQuizResponse } from '../../shared/api';
import type { QuizDoc } from '../../shared/schemas/quiz';
import { api } from './api';

export type SaveState = 'saved' | 'dirty' | 'saving' | 'error' | 'conflict';

const DEBOUNCE_MS = 800;

/**
 * Debounced whole-document autosave with optimistic concurrency. At most one
 * PUT is in flight; edits made meanwhile are saved right after it. A 409 stops
 * saving (another tab/device won) until the page reloads the quiz.
 */
export function useAutosave(quizId: number, initialRevision: number) {
  const [state, setState] = useState<SaveState>('saved');
  /** Why the last save failed (cleared by the next success); `issues` names what was refused. */
  const [error, setError] = useState<{ code: ApiErrorCode; issues?: string[] } | null>(null);
  const revision = useRef(initialRevision);
  const pending = useRef<QuizDoc | null>(null);
  const inFlight = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const stopped = useRef(false);

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    if (inFlight.current || !pending.current || stopped.current) return;
    const doc = pending.current;
    pending.current = null;
    inFlight.current = true;
    setState('saving');
    const r: SaveQuizResponse = await api('PUT', `/quizzes/${quizId}`, { doc, revision: revision.current });
    inFlight.current = false;
    if (r.ok) {
      setError(null);
      revision.current = r.revision;
      if (pending.current) void flush();
      else setState('saved');
      return;
    }
    if (r.error === 'conflict') {
      stopped.current = true;
      setState('conflict');
      return;
    }
    pending.current ??= doc; // keep the unsaved doc for Retry
    setError({ code: r.error, issues: r.issues });
    setState('error');
  }, [quizId]);

  const schedule = useCallback(
    (doc: QuizDoc) => {
      if (stopped.current) return;
      pending.current = doc;
      setState((s) => (s === 'saving' ? s : 'dirty'));
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), DEBOUNCE_MS);
    },
    [flush],
  );

  // Warn before leaving with unsaved changes; flush on unmount (route change).
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (pending.current || inFlight.current) e.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      void flush();
    };
  }, [flush]);

  return { state, error: error?.code ?? null, issues: error?.issues ?? null, schedule, retry: flush };
}
