import { useEffect, useState } from 'react';
import type { FeaturesResponse } from '../../shared/api';
import { FEATURES, type FeatureId } from '../../shared/features';
import { api } from './api';
import { useAuth } from './auth';
import type { Translate } from './i18n';

// Which features are admins-only right now (shared/features.ts). Fetched once
// per page load; the admin Settings page refreshes it after a save.

let cached: Set<FeatureId> | null = null;
let inFlight: Promise<Set<FeatureId>> | null = null;
const listeners = new Set<(s: Set<FeatureId>) => void>();

function load(): Promise<Set<FeatureId>> {
  inFlight ??= api<{ adminOnly: FeatureId[] }>('GET', '/quizzes/features').then((r: FeaturesResponse) => {
    inFlight = null;
    cached = new Set(r.ok ? r.adminOnly : []);
    for (const l of listeners) l(cached);
    return cached;
  });
  return inFlight;
}

/** Forget the cached list (after an admin changes it) and fetch it again. */
export function refreshFeatures(): void {
  cached = null;
  void load();
}

/**
 * - `on`: anyone can use it.
 * - `preview`: admins-only, and this admin can use it here (a private quiz): shown with a 🧪 mark.
 * - `off`: not here: hidden from hosts; shown disabled to an admin in a public quiz.
 */
export type FeatureState = 'on' | 'preview' | 'off';
export interface FeatureGate {
  state(id: FeatureId): FeatureState;
  /** Hosts never see an admins-only feature; an admin sees it (disabled when off). */
  visible(id: FeatureId): boolean;
}

export function useFeatureGate(quizIsPublic: boolean): FeatureGate {
  const { user } = useAuth();
  const [adminOnly, setAdminOnly] = useState<Set<FeatureId> | null>(cached);
  useEffect(() => {
    listeners.add(setAdminOnly);
    if (!cached) void load();
    return () => void listeners.delete(setAdminOnly);
  }, []);
  const isAdmin = user?.role === 'admin';
  const state = (id: FeatureId): FeatureState => {
    // Until the list arrives, nothing is held back (the server still checks).
    if (!adminOnly?.has(id)) return 'on';
    return isAdmin && !quizIsPublic ? 'preview' : 'off';
  };
  return { state, visible: (id) => state(id) !== 'off' || isAdmin };
}

export function featureLabel(t: Translate, id: string): string {
  const f = FEATURES.find((x) => x.id === id);
  if (!f) return id;
  return f.type ? t(`type_${f.type}`) : t(`feature_${f.id}`);
}
