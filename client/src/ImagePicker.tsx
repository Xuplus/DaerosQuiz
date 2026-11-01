import { useRef, useState } from 'react';
import type { ApiErrorCode } from '../../shared/api';
import { useT } from './i18n';
import { mediaUrl, uploadImage } from './media';

/**
 * Upload / preview / remove one image. `compact` is the small square used on
 * answer options; the full size is used for the question image.
 */
export function ImagePicker({
  value,
  onChange,
  compact,
}: {
  value: string | null;
  onChange: (ref: string | null) => void;
  compact?: boolean;
}) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiErrorCode | null>(null);

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    const r = await uploadImage(file);
    setBusy(false);
    if (r.ok) onChange(r.ref);
    else setError(r.error);
  };

  const fileInput = (
    <input
      ref={input}
      type="file"
      accept="image/jpeg,image/png,image/webp,image/gif"
      hidden
      onChange={(e) => {
        void pick(e.target.files?.[0]);
        e.target.value = '';
      }}
    />
  );

  return (
    <div className={`image-picker ${compact ? 'compact' : ''}`}>
      {value ? (
        <div className="image-preview">
          <img src={mediaUrl(value)} alt="" onClick={() => input.current?.click()} />
          <button type="button" className="image-remove" title={t('remove_image')} aria-label={t('remove_image')} onClick={() => onChange(null)}>
            ×
          </button>
        </div>
      ) : (
        <button type="button" className="image-add" disabled={busy} onClick={() => input.current?.click()} title={t('add_image')}>
          {compact ? (busy ? '…' : '🖼') : busy ? t('uploading') : t('add_image')}
        </button>
      )}
      {fileInput}
      {error && <span className="field-error">{t(`err_${error}`)}</span>}
    </div>
  );
}
