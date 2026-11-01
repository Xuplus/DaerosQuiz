import type { ZodType } from 'zod';
import type { ApiError } from '../../shared/api';
import { PASSWORD_MIN } from '../../shared/schemas/auth';
import { useT } from './i18n';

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
  // Field messages are more useful than the generic "check the form".
  if (err.fields?.length) for (const f of err.fields) lines.push(t(`field_${f}`, { n: PASSWORD_MIN }));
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
