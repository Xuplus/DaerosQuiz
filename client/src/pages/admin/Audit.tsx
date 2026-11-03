import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { AuditEntry } from '../../../../shared/api';
import { api } from '../../api';
import { FormError, fromApi, type FormErr } from '../../forms';
import { featureLabel } from '../../features';
import { dictionaries, useLang, useT, type Translate } from '../../i18n';

const GROUPS = ['', 'user', 'quiz', 'game', 'settings'] as const;

/** One detail value; changes are `{ from, to }`. */
function show(t: Translate, key: string, v: unknown): string {
  if (v && typeof v === 'object' && 'from' in v && 'to' in v) return `${show(t, key, v.from)} → ${show(t, key, v.to)}`;
  if (key === 'signupPolicy' && typeof v === 'string') return t(`policy_${v}`);
  if (key === 'role' && (v === 'admin' || v === 'host')) return t(`role_${v}`);
  if (key.startsWith('feature.') && (v === 'everyone' || v === 'admins')) return t(`access_${v}`);
  if (key === 'visibility' && (v === 'public' || v === 'private')) return t(`visibility_${v}`);
  if (v === 'changed') return t('audit_changed');
  return String(v);
}

/** The detail line under an entry. Ids of things already named (host, owner) and a repeated title are left out. */
function details(t: Translate, e: AuditEntry): string {
  const d = e.detail;
  if (!d) return '';
  if ('from' in d && 'to' in d) return show(t, e.action === 'user.role' ? 'role' : '', d);
  return Object.entries(d)
    .filter(([k, v]) => !['hostId', 'owner'].includes(k) && !(k === 'title' && v === e.targetLabel))
    .map(([k, v]) => {
      const label = k.startsWith('feature.') ? featureLabel(t, k.slice('feature.'.length)) : dictionaries.en[`detail_${k}`] ? t(`detail_${k}`) : k;
      return v === true ? label : `${label}: ${show(t, k, v)}`;
    })
    .join(' · ');
}

export function AdminAudit() {
  const t = useT();
  const { lang } = useLang();
  const [group, setGroup] = useState<(typeof GROUPS)[number]>('');
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [more, setMore] = useState(false);
  const [err, setErr] = useState<FormErr | null>(null);

  const load = useCallback(
    async (before?: number) => {
      const params = new URLSearchParams();
      if (group) params.set('group', group);
      if (before) params.set('before', String(before));
      const r = await api<{ entries: AuditEntry[]; more: boolean }>('GET', `/admin/audit?${params}`);
      if (!r.ok) return setErr(fromApi(r));
      setEntries((prev) => (before && prev ? [...prev, ...r.entries] : r.entries));
      setMore(r.more);
    },
    [group],
  );

  useEffect(() => {
    setEntries(null);
    void load();
  }, [load]);

  const when = (ms: number) => new Date(ms).toLocaleString(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const action = (a: string) => (dictionaries.en[`audit_${a.replace('.', '_')}`] ? t(`audit_${a.replace('.', '_')}`) : a);
  const target = (e: AuditEntry) => {
    const label = e.targetLabel ?? (e.detail?.title as string | undefined) ?? (e.targetId !== null ? `#${e.targetId}` : null);
    if (!label) return null;
    if (e.targetType === 'quiz' && e.targetLabel !== null) return <Link to={`/edit/${e.targetId}`}>{label || t('untitled')}</Link>;
    if (e.targetType === 'game' && e.targetLabel !== null) return <Link to={`/reports/${e.targetId}`}>{label}</Link>;
    return <span>{label}</span>;
  };

  return (
    <section className="card">
      <h2>{t('admin_tab_audit')}</h2>
      <div className="tabs">
        {GROUPS.map((g) => (
          <button key={g} className={group === g ? 'active' : ''} onClick={() => setGroup(g)}>
            {t(`audit_group_${g || 'all'}`)}
          </button>
        ))}
      </div>
      <FormError err={err} />
      {entries === null ? (
        <p className="muted">{t('loading')}</p>
      ) : entries.length === 0 ? (
        <p className="muted">{t('no_audit')}</p>
      ) : (
        <ul className="audit-list">
          {entries.map((e) => (
            <li key={e.id}>
              <time className="hint">{when(e.at)}</time>
              <div>
                <strong>{e.actorName ?? (e.actorId === null ? t('audit_system') : t('audit_deleted_user'))}</strong> {action(e.action)}{' '}
                {target(e)}
                {e.detail && <div className="hint">{details(t, e)}</div>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {more && (
        <button className="ghost" onClick={() => void load(entries?.[entries.length - 1]?.id)}>
          {t('load_more')}
        </button>
      )}
    </section>
  );
}
