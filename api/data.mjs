// GET /api/data?name=<source> — fresh dashboard data, same shape as dashboard/data/<source>.json.
// The response is cached on Vercel's CDN (s-maxage) and refreshed in the background
// (stale-while-revalidate), so visitors get an instant answer and the upstream APIs are hit
// at most once per maxAge. On error nothing is cached and the page falls back to its snapshot.

import { SOURCES } from './_lib/sources.mjs';

export async function GET(request) {
  const name = new URL(request.url).searchParams.get('name');
  const source = SOURCES[name];
  if (!source) return Response.json({ error: 'unknown source', sources: Object.keys(SOURCES) }, { status: 404 });
  try {
    const data = await source.build();
    return Response.json({ ...data, fetchedAt: new Date().toISOString(), live: true }, {
      headers: { 'Cache-Control': `public, max-age=0, s-maxage=${source.maxAge}, stale-while-revalidate=604800` },
    });
  } catch (e) {
    console.error(`[api/data] ${name}:`, e);
    return Response.json({ error: String(e.message || e) }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
