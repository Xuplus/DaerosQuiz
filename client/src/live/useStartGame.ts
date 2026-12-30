import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Ack } from '../../../shared/protocol';
import { useT } from '../i18n';
import { socket } from '../socket';

/** "▶ Play": open a live game for a quiz and go to the host control screen. With `from`, a test from that question on. */
export function useStartGame() {
  const t = useT();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function play(quizId: number, from?: number): Promise<void> {
    setError(null);
    setBusy(true);
    let r: Ack<{ pin: string }>;
    try {
      r = await socket.timeout(5000).emitWithAck('host:open', { quizId, from });
    } catch {
      setError(t('live_err_offline'));
      setBusy(false);
      return;
    }
    setBusy(false);
    if (r.ok) return navigate(`/host/live/${r.pin}`);
    if (r.error === 'quiz_not_ready') {
      const nums = (r.issues ?? []).map((i) => i.question + 1).join(', ');
      setError(nums ? t('live_err_quiz_issues', { list: nums }) : t('live_err_quiz_empty'));
    } else setError(t(`live_err_${r.error}`));
  }

  return { play, error, busy, clearError: () => setError(null) };
}
