// Live data builders for the dashboard. Each builder returns the same JSON shape as the matching
// snapshot in dashboard/data/*.json, so the page works with either.
// Used by api/data.mjs (Vercel function, cached on the CDN) and scripts/build-snapshots.mjs (local files).

import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;

// fetch with retries on 429/5xx
async function getJson(url, init, tries = 4) {
  for (let i = 0; i < tries; i++) {
    const res = await fetch(url, init);
    if (res.ok) return res.json();
    if (res.status !== 429 && res.status < 500) throw new Error(`${res.status} ${url}`);
    await sleep(1500 * (i + 1));
  }
  throw new Error(`gave up: ${url}`);
}

// Runs a limited number of async tasks at once
async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

const apiJsSource = () => readFileSync(path.join(ROOT, 'dashboard/js/api.js'), 'utf8');

// ---------------------------------------------------------------- Arkreen

const ARKREEN_API = 'https://costdownapi.arkreen.com/v1';
// Arkreen's 'energy' has no documented unit; 1e6 → kWh matches meter ratings (best-effort, see git history)
const ENERGY_TO_KWH = 1e6;
const STANDARD = 4; // minerType with per-day energy history
export const ARKREEN_SITES = [
  { id: 'site_drago', name: 'Drago', address: '0x95698e8c98bff2891c564d9e8ac19c62b9b4877c' },
  { id: 'site_kazkove', name: 'Kazkove', address: '0xDD398FDCe78520880464F9704FC6a6f44A11d31C' },
  { id: 'site_tepla_gora', name: 'Tepla Gora', address: '0xD1Eaf98cA2303737888F6BD5D6D5FD3FFcbF164E' },
  { id: 'site_zhyvyi_dim', name: 'Zhyvyi Dim', address: '0x1928d078f230d9e535eb89db3a3c5d84849c5e93' },
  { id: 'site_happy_people', name: 'Happy People', address: '0x6Bc8cCaDb2eABdEf24113f468e263F0775EC09aB' },
  { id: 'site_sv_samara', name: 'SV Samara', address: '0x8713F971d3edE75e484edDbB8E89DfD0530138C8' },
];

async function rpc(method, params) {
  const j = await getJson(ARKREEN_API, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}

export async function arkreenMiners() {
  const today = new Date().toISOString().slice(0, 10);
  const miners = await Promise.all(ARKREEN_SITES.map(async (m) => {
    try {
      const [owner, trend] = await Promise.all([
        rpc('agg_getOwnerStatsByAddress', { address: m.address }),
        rpc('agg_getUserRewardLatest30DaysDashboard', { owner: m.address }).catch(() => null),
      ]);
      const t = (owner && owner.total) || {};
      // The trend is cumulative-to-date: diff consecutive points into daily earnings, skip today (partial)
      const pts = (((trend && trend.dailyRewards) || []).filter((p) => p.date < today))
        .sort((a, b) => (a.date < b.date ? -1 : 1));
      const daily = pts.slice(1).map((p, i) => ({
        date: p.date, akre: round(Math.max(Number(p.total) - Number(pts[i].total), 0), 4),
      }));
      return {
        id: m.id, name: m.name, address: m.address,
        totalKwh: round(Number(t.energy || 0) / ENERGY_TO_KWH, 2),
        totalReward: round(Number(t.total_reward || 0), 2),
        minerCount: parseInt(t.miner_count || 0, 10),
        daily,
      };
    } catch (e) {
      return { id: m.id, name: m.name, address: m.address, totalKwh: 0, totalReward: 0, minerCount: 0, daily: [], error: e.message };
    }
  }));
  const byDate = {};
  for (const m of miners) for (const d of m.daily) byDate[d.date] = (byDate[d.date] || 0) + d.akre;
  return {
    miners,
    dailyProduction: Object.keys(byDate).sort().map((date) => ({ date, akre: round(byDate[date], 2) })),
    totalKwh: round(miners.reduce((s, m) => s + m.totalKwh, 0), 2),
    totalReward: round(miners.reduce((s, m) => s + m.totalReward, 0), 2),
    minerCount: miners.length,
  };
}

export async function arkreenMonthly() {
  // Last 6 complete calendar months (UTC), oldest first
  const now = new Date();
  const months = [];
  for (let i = 6; i >= 1; i--) months.push(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)).toISOString().slice(0, 7));

  const sites = await Promise.all(ARKREEN_SITES.map(async (site) => {
    const list = await rpc('agg_queryMinersDetailByOwner', { owner: site.address, page: 1, limit: 100, minerType: STANDARD });
    const std = (list && list.items) || [];
    const byMonth = Object.fromEntries(months.map((m) => [m, 0]));
    let firstDate = null;
    await pool(std, 4, async (m) => {
      for (let page = 1; ; page++) {
        const r = await rpc('agg_queryMinerDailyEnergy', { miner_address: m.address, page, limit: 100, minerType: STANDARD });
        for (const it of r.items || []) {
          const mo = it.date.slice(0, 7);
          if (mo in byMonth) byMonth[mo] += it.daily_energy / ENERGY_TO_KWH;
          if (!firstDate || it.date < firstDate) firstDate = it.date;
        }
        if (!(r.items || []).length || page >= (r.totalPages || 1)) break;
      }
    });
    const hasHistory = std.length > 0;
    return {
      name: site.name, address: site.address, hasHistory, historyFrom: firstDate,
      standardKwh: round(std.reduce((s, m) => s + (m.total_energy || 0), 0) / ENERGY_TO_KWH, 2),
      monthly: hasHistory ? Object.fromEntries(Object.entries(byMonth).map(([k, v]) => [k, round(v, 1)])) : null,
    };
  }));
  return { months, sites };
}

// ---------------------------------------------------------------- Sarafu reports

const SARAFU_VOUCHERS = {
  '0x096305EA606B1D5dC710eDae23c8a07993a323ab': 'Tepla Hora',
  '0x100546fa90ce08FB0Fc77E8fc4b15437aFDCFd6d': 'Omelyanivka',
  '0x70325D3d9a7276C2444CaE3025E4E9C9BE3996cD': 'Svitanok',
  '0x8c7b8148117E6d6A37eB789E48107B371308b61a': 'Happy People',
  '0x0F5BE6FAd57cC3813210Fc95e436B78E3Fec5CB9': 'Charivne',
  '0x4BB4D96840Ee960cE103abe3409Afde450E81F29': 'Living Home',
  '0x36068337faA077351b7Cd73eE1eD39f2801031A4': 'Radaria',
  '0x38ccBFDb0CD66ad7c102d73029493F60671Fa91B': 'Hobbit Terra',
  '0x00cdeEF9A70E0b8128055adD3dE3c48f745E5b98': 'Sunrise Ecovillage',
  '0x386E88BA20EF11c8E04f4904038A05CBAfD91199': 'Bushanska Toloka',
  '0x640799065442b9Fed96edeA7Ee38FdCF03584c41': 'MaistryMy',
  '0xD7B95aaD5cec0aD8cb4350eE51521B63674444FF': 'Etnokod',
  '0x2bB8552D246640ff2e51E72Bfd3B822d11ba7C41': 'New Mayapur',
  '0xC013697bA7aDb9b29C58186234f0A304A3B43979': 'Dzin Space',
  '0x339C049CCa1E33607eb6cd0FdD1Cb20541ca1953': 'Potoky',
  '0xf4C346853d2dd9e5049acEcB5fF824d256a281E5': 'Velyka Rodyna',
  '0x8204605eCD0052A6340CbA512fB68aF911d9f3c0': 'Prilestnoe',
  '0xc4b2Ea06AC1e8617FEE636Fc10152bFD0baF7Cda': 'Rodniki',
  '0x24fa9fA92fC131c94Cac9F2C15DA1147CE77F3d6': 'Space of Love',
  '0x2F559036B4D4ceD968b4E8a120b750A0c45953F5': 'Eco-center School Life',
  '0x3b36c220617e1810932393219A94Cc7Ae0edaD0e': 'Pokuttya School',
  '0x4ceEC475B783ED868D70f0B822Ac880E93331f74': 'Ohra Workshop',
  '0x8f7597F01870496a35f2621e4F7Cd5432B795D9D': 'Veloselo',
  '0xf05f36b8e3216875cE12330bd73Fe77Fa2a035BE': 'Prostir Lyubovi',
  '0xaB6a92480A409246dd58f55f506DB5F21cd5B1fD': 'Lubodarove EcoHub',
  '0x96597fdC85D1b3e287f45a76FF00bF67EC2aBc65': 'Veseli Kurkuli',
};

export async function sarafuReports() {
  const input = encodeURIComponent(JSON.stringify({ json: { limit: 2000, cursor: 0, vouchers: Object.keys(SARAFU_VOUCHERS) } }));
  const data = await getJson(`https://sarafu.network/api/trpc/report.list?input=${input}`);
  const items = data.result.data.json.items;
  const counts = Object.fromEntries(Object.values(SARAFU_VOUCHERS).map((n) => [n, 0]));
  const tagCounts = {};
  for (const it of items) {
    for (const a of it.vouchers || []) if (SARAFU_VOUCHERS[a]) counts[SARAFU_VOUCHERS[a]]++;
    for (const t of it.tags || []) tagCounts[t] = (tagCounts[t] || 0) + 1;
  }
  return {
    totalReports: items.length,
    totalVouchers: Object.keys(SARAFU_VOUCHERS).length,
    settlements: Object.entries(SARAFU_VOUCHERS)
      .map(([address, name]) => ({ name, address, reports: counts[name], url: `https://sarafu.network/vouchers/${address}` }))
      .sort((a, b) => b.reports - a.reports),
    tags: Object.entries(tagCounts).map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count),
  };
}

// ---------------------------------------------------------------- Hypercerts & Sarafu pools (Blockscout)
// Runs the dashboard's own fetch functions from api.js with a throttled, retrying fetch.
// In Node their relative snapshot URLs throw, so they take their live Blockscout path.

function apiJsContext() {
  let chain = Promise.resolve();
  const politeFetch = (url) => {
    const run = async () => {
      for (let i = 0; i < 6; i++) {
        const res = await fetch(url);
        if (res.status !== 429 && res.status < 500) { await sleep(250); return res; }
        await sleep(1500 * (i + 1));
      }
      return fetch(url);
    };
    const p = chain.then(run, run);
    chain = p.catch(() => {});
    return p;
  };
  const ctx = vm.createContext({
    fetch: politeFetch, AbortController, URL, URLSearchParams, setTimeout, clearTimeout,
    console: { log() {}, warn: console.warn, error: console.error }, performance, Promise, Set, Map, Math, Date, JSON, parseInt, parseFloat, Array, Object, Number, String, Error,
  });
  vm.runInContext(apiJsSource(), ctx);
  return ctx;
}

export async function hypercerts() {
  return vm.runInContext('fetchHypercertsData()', apiJsContext());
}

export async function sarafuPools() {
  const data = await vm.runInContext('fetchSarafuData()', apiJsContext());
  if (data.pools.some((p) => p.error)) throw new Error('some Sarafu pools failed: ' + data.pools.filter((p) => p.error).map((p) => p.name).join(', '));
  return data;
}

// ---------------------------------------------------------------- INAT eco-credit sales (Celo)

export async function inat() {
  const m = apiJsSource().match(/\n  inat: (\{[\s\S]*?\n  \}),\n  giveth:/);
  if (!m) throw new Error('Could not locate inat config in api.js');
  const cfg = new Function(`return (${m[1]})`)();

  // Marketplace is an ERC1967 proxy: Blockscout no longer decodes its methods, so match raw selectors
  const SEL = { buyCredits: '0x479c8457', createListing: '0xebc34929', cancelListing: '0x305a67a8' };
  const word = (input, i) => BigInt('0x' + (input.slice(10 + i * 64, 10 + (i + 1) * 64) || '0'));

  const allTxs = [];
  let next = '';
  for (let page = 0; page < 40; page++) {
    const r = await getJson(`${cfg.v2BaseUrl}/addresses/${cfg.marketplace}/transactions${next}`, undefined, 5);
    allTxs.push(...(r.items || []));
    if (!r.next_page_params) break;
    next = '?' + new URLSearchParams(r.next_page_params).toString();
    await sleep(250);
  }
  const counters = await getJson(`${cfg.v2BaseUrl}/addresses/${cfg.carbonBatch}/counters`, undefined, 3).catch(() => ({}));

  const ok = (t) => t.status === 'ok';
  const sel = (t) => (t.raw_input || '').slice(0, 10).toLowerCase();
  const buys = allTxs.filter((t) => ok(t) && sel(t) === SEL.buyCredits);
  const purchases = await pool(buys, 2, async (tx) => {
    const transfers = (await getJson(`${cfg.v2BaseUrl}/transactions/${tx.hash}/token-transfers`, undefined, 5).catch(() => ({ items: [] }))).items || [];
    let revenue = 0;
    for (const t of transfers) {
      const token = t.token || {};
      if (!(token.symbol || '').toUpperCase().includes('USD')) continue;
      const total = t.total || {};
      revenue += parseInt(total.value || '0', 10) / 10 ** parseInt(total.decimals || token.decimals || '6', 10);
    }
    await sleep(250);
    return { listingId: Number(word(tx.raw_input, 0)), amount: Number(word(tx.raw_input, 1)), revenue };
  });

  const D = 1e6; // INAT credits use 6 decimals
  return {
    projects: cfg.projects.map((proj) => {
      const sales = purchases.filter((p) => p.listingId === proj.listing);
      return { ...proj, sales: sales.length, totalCredits: sales.reduce((s, x) => s + x.amount, 0) / D, revenue: sales.reduce((s, x) => s + x.revenue, 0), live: true };
    }),
    totalPurchases: purchases.length,
    totalCreditsSold: purchases.reduce((s, x) => s + x.amount, 0) / D,
    totalListings: allTxs.filter((t) => ok(t) && sel(t) === SEL.createListing).length,
    cancelledListings: allTxs.filter((t) => ok(t) && sel(t) === SEL.cancelListing).length,
    totalRevenue: purchases.reduce((s, x) => s + x.revenue, 0),
    carbonBatchTxs: parseInt(counters.transactions_count || '0', 10),
  };
}

// ---------------------------------------------------------------- Silvi (one API key per project)

export function silviKeys(env = process.env) {
  const keys = {};
  for (const [k, v] of Object.entries(env)) if (k.startsWith('SILVI_KEY_') && v) keys[k.slice(10)] = v.trim().replace(/^["']|["']$/g, '');
  return keys;
}

function bbox(geometry) {
  const pts = [];
  (function walk(c) { if (typeof c[0] === 'number') pts.push(c); else c.forEach(walk); })(geometry.coordinates);
  if (!pts.length) return null;
  const lngs = pts.map((p) => p[0]); const lats = pts.map((p) => p[1]);
  return { minLng: Math.min(...lngs), maxLng: Math.max(...lngs), minLat: Math.min(...lats), maxLat: Math.max(...lats) };
}

export async function silvi() {
  const keys = silviKeys();
  if (!Object.keys(keys).length) throw new Error('No SILVI_KEY_* environment variables');
  const get = (key, p, params = {}) => {
    const url = new URL('https://api.silvi.earth/public-api' + p);
    url.searchParams.set('key', key);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    return getJson(url);
  };
  const count = (key, p) => get(key, p, { page_size: 1 }).then((r) => (typeof r.count === 'number' ? r.count : null)).catch(() => null);

  const projects = (await pool(Object.values(keys), 4, async (key) => {
    const p = (await get(key, '/')).project;
    if (!p) return null; // key is not project-scoped
    const id = p.id;
    const e = {
      id, title: p.title, status: p.status, website: p.website_url || null,
      areaHa: null, zones: p.mrv_stats ? p.mrv_stats.zone_count : null, lat: null, lng: null,
      trees: null, logs: null, seedBeds: null, pottedBeds: null,
    };
    try {
      const gis = await get(key, `/projects/${id}/gis/`);
      const zones = (gis.zones || []).map((z) => ({ ...z, geometry: typeof z.geometry === 'string' ? JSON.parse(z.geometry) : z.geometry }));
      // Project area = sum of boundary zones ("site" zones lie inside a boundary and would double count)
      const boundaries = zones.filter((z) => z.zone_type === 'boundary');
      const areaZones = boundaries.length ? boundaries : zones;
      e.areaHa = round(areaZones.reduce((s, z) => s + (z.area_in_ha || 0), 0), 2);
      const biggest = [...areaZones].sort((a, b) => (b.area_in_ha || 0) - (a.area_in_ha || 0))[0];
      const b = biggest && biggest.geometry && bbox(biggest.geometry);
      if (b) { e.lat = +((b.minLat + b.maxLat) / 2).toFixed(5); e.lng = +((b.minLng + b.maxLng) / 2).toFixed(5); }
    } catch { /* keep nulls */ }
    [e.trees, e.logs, e.seedBeds, e.pottedBeds] = await Promise.all(
      ['trees', 'logs', 'seed-beds', 'potted-beds'].map((s) => count(key, `/projects/${id}/${s}/`)));
    return e;
  })).filter(Boolean).sort((a, b) => a.id - b.id);
  return { projects };
}

// ---------------------------------------------------------------- registry
// name → builder and how long the CDN may serve a cached copy before refreshing it in the background

export const SOURCES = {
  'arkreen-miners': { build: arkreenMiners, maxAge: 3600 },
  'arkreen-monthly': { build: arkreenMonthly, maxAge: 6 * 3600 },
  'sarafu-reports': { build: sarafuReports, maxAge: 3600 },
  'sarafu-pools': { build: sarafuPools, maxAge: 3 * 3600 },
  hypercerts: { build: hypercerts, maxAge: 6 * 3600 },
  inat: { build: inat, maxAge: 3 * 3600 },
  silvi: { build: silvi, maxAge: 6 * 3600 },
};
