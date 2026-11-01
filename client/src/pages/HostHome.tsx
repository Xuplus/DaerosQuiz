import { useT } from '../i18n';

// Placeholder until the quiz editor + library land in phase 2.
export function HostHome() {
  const t = useT();
  return (
    <section className="card">
      <h2>{t('my_quizzes_title')}</h2>
      <p className="muted">{t('my_quizzes_soon')}</p>
    </section>
  );
}
