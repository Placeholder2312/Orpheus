import { defaultSet, json, type ApiSet, type Env } from '../_lib/shared';

export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  const raw = await env.STORE.get('set.json');
  if (!raw) return json(defaultSet());
  try {
    const parsed = JSON.parse(raw) as ApiSet;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.songs)) {
      return json(defaultSet());
    }
    return json(parsed);
  } catch {
    return json(defaultSet());
  }
};
