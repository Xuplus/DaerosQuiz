import type { ZodType } from 'zod';
import type { ApiError } from '../../shared/api';
import { PASSWORD_MIN } from '../../shared/schemas/auth';
import { featureLabel } from './features';
import { useT } from './i18n';

/** Errors whose `issues` are feature ids (shared/features.ts), not fields. */
const FEATURE_ERRORS = new Set<string>(['feature_restricted', 'preview_public']);

/** A form's error state: an API error code and/or the invalid field paths. */
export interface FormErr {
  code?: ApiError['error'];
  fields?: string[];
  /** A message key that isn't an API code (e.g. 'pw_mismatch'). */
  key?: string;
}

/**
 * Validate with the same shared schema the server uses. Returns the parsed
 * value, or the invalid field paths.
 */
export function check<T>(schema: ZodType<T>, value: unknown): { data: T } | { err: FormErr } {
  const r = schema.safeParse(value);
  if (r.success) return { data: r.data };
  return { err: { fields: [...new Set(r.error.issues.map((i) => String(i.path[0] ?? '')))] } };
}

export function fromApi(e: ApiError): FormErr {
  return { code: e.error, fields: e.issues };
}

export function FormError({ err }: { err: FormErr | null }) {
  const t = useT();
  if (!err) return null;
  const lines: string[] = [];
  if (err.code && FEATURE_ERRORS.has(err.code)) {
    lines.push(t(`err_${err.code}`, { features: (err.fields ?? []).map((f) => featureLabel(t, f)).join(', ') || '—' }));
  }
  // Field messages are more useful than the generic "check the form".
  else if (err.fields?.length) for (const f of err.fields) lines.push(t(`field_${f}`, { n: PASSWORD_MIN }));
  else if (err.code) lines.push(t(`err_${err.code}`));
  if (err.key) lines.push(t(err.key));
  return (
    <div className="form-error" role="alert">
      {lines.map((l) => (
        <p key={l}>{l}</p>
      ))}
    </div>
  );
}
