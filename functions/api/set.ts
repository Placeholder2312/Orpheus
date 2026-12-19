import { defaultSet, json, normalizeA4, type ApiSet, type Env } from '../_lib/shared';

export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  const raw = await env.STORE.get('set.json');
  if (!raw) return json(defaultSet());
  try {
    const parsed = JSON.parse(raw) as ApiSet;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.songs)) {
      return json(defaultSet());
    }
    return json({ ...parsed, a4: normalizeA4(parsed.a4) });
  } catch {
    return json(defaultSet());
  }
};
