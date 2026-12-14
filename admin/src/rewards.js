// GR8 Rewards helpers for the Users screens: points / tier live in user meta (gr8_user_points, gr8_user_tier)
import { useEffect, useState } from 'react';
import { api, custom } from './api';

export const DEFAULT_TIER_NAMES = { gold: 'Bronze', sapphire: 'Silver', platinum: 'Gold' };

let tierNamesPromise = null;
// Tier display names from Reward Settings (falls back to the defaults if they can't be loaded)
export function useTierNames() {
  const [names, setNames] = useState(DEFAULT_TIER_NAMES);
  useEffect(() => {
    if (!tierNamesPromise) {
      tierNamesPromise = api.get(custom('admin/plugins/rewards/settings'))
        .then((r) => ({ ...DEFAULT_TIER_NAMES, ...Object.fromEntries(Object.entries(r.tiers || {}).filter(([, t]) => t.name).map(([s, t]) => [s, t.name])) }))
        .catch(() => { tierNamesPromise = null; return DEFAULT_TIER_NAMES; });
    }
    let live = true;
    tierNamesPromise.then((n) => live && setNames(n));
    return () => { live = false; };
  }, []);
  return names;
}

export const metaValue = (u, key, fallback = '') => {
  const m = (u.meta_data || []).find((x) => x.key === key);
  return m === undefined ? fallback : m.value;
};
export const userPoints = (u) => parseInt(metaValue(u, 'gr8_user_points', '0'), 10) || 0;
// Same as the old site's gr8_get_user_tier_name(): "Unknown" when the user has no tier yet
export const userTierName = (u, names) => {
  const t = metaValue(u, 'gr8_user_tier', '');
  return t ? names[t] || t : 'Unknown';
};
// "platinum tier bonus" → "Gold Tier Bonus", other actions → "Follow Facebook" etc.
export function actionLabel(action, names) {
  const a = String(action || '-');
  const m = a.toLowerCase().match(/^(\w+) tier bonus$/);
  if (m) return `${names[m[1]] || m[1]} Tier Bonus`;
  return a.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}
