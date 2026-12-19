import { defaultSet, json, type ApiSet, type Env } from '../_lib/shared';

export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  const object = await env.BUCKET.get('set.json');
  if (!object) return json(defaultSet());
  try {
    const parsed = (await object.json()) as ApiSet;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.songs)) {
      return json(defaultSet());
    }
    return json(parsed);
  } catch {
    return json(defaultSet());
  }
};
