// Provider pool — each entry is one upstream "bot service" that actually
// holds the Free Fire guest-bot accounts and sends the likes.
// Configure any of them via Vercel env vars (see .env.example). The first
// provider that succeeds wins; failures fall through to the next one.

const TIMEOUT_MS = 25000;

async function fetchJson(url, options = {}, timeoutMs = TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: ctrl.signal });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 300) }; }
    return { status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// Normalize every provider's schema into one shape.
function normalize(p, d) {
  const before = num(d.LikesbeforeCommand ?? d.likes_before);
  const after = num(d.LikesafterCommand ?? d.likes_after);
  let given = num(d.LikesGivenByAPI ?? d.LikesGiven ?? d.LikesUsed ?? d.likes_added);
  if (given === null && before !== null && after !== null) given = after - before;
  return {
    ok: true,
    provider: p.name,
    uid: String(d.UID ?? d.uid ?? ''),
    nickname: d.PlayerNickname ?? d.player ?? d.nickname ?? 'Unknown',
    likesBefore: before,
    likesAfter: after,
    likesGiven: given,
  };
}

function fail(msg) { const e = new Error(msg); e.isProviderFail = true; throw e; }

// ---- Provider adapters -------------------------------------------------

async function emon(uid) {
  const key = process.env.EMON_API_KEY;
  if (!key) return null;
  const { data } = await fetchJson(
    `https://api.freefirelike.com/like?key=${encodeURIComponent(key)}&uid=${encodeURIComponent(uid)}`
  );
  if (Number(data.status) !== 1) fail(data.message || 'EMON API rejected the request');
  return normalize({ name: 'EMON AXC' }, data);
}

async function fentas(uid) {
  const user = process.env.FENTAS_USERNAME;
  const key = process.env.FENTAS_API_KEY;
  if (!user || !key) return null;
  const url = `https://fflike.fentas.com/api/like?username=${encodeURIComponent(user)}&key=${encodeURIComponent(key)}&uid=${encodeURIComponent(uid)}&like=100`;
  const { data } = await fetchJson(url);
  if (data.success !== true) fail(data.message || 'Fentas API rejected the request');
  return normalize({ name: 'Fentas LikeBot' }, data);
}

// Free Fire Community API — GET /api/v1/likes actually sends likes.
// Docs: https://developers.freefirecommunity.com/en/docs (Paid with Likes
// credits; 1 credit/request; credits & Likes-only keys never expire).
// Requires a non-library User-Agent or the edge firewall returns 403.
async function ffcLikes(uid) {
  const key = process.env.FF_LIKES_API_KEY;
  if (!key) return null;
  const url = `https://developers.freefirecommunity.com/api/v1/likes?region=ind&uid=${encodeURIComponent(uid)}`;
  const { data } = await fetchJson(url, {
    headers: {
      'x-api-key': key,
      'User-Agent': 'FFLikeIndia/1.0 (+https://ff-like-india.vercel.app)',
    },
  }, 40000);
  if (Number(data.status) !== 1 || !data.response) {
    fail(data.message || data.error || `FFC rejected the request${data.code ? ` (${data.code})` : ''}`);
  }
  const r = data.response;
  const before = num(r.LikesbeforeCommand);
  const after = num(r.LikesafterCommand);
  let given = num(r.LikesCreditedToAccount ?? r.LikesGivenByAPI);
  if (given === null && before !== null && after !== null) given = after - before;
  return {
    ok: true,
    provider: 'FFC Likes',
    uid: String(r.UID ?? uid),
    nickname: r.PlayerNickname ?? 'Unknown',
    likesBefore: before,
    likesAfter: after,
    likesGiven: given,
    creditsRemaining: num(data.credits?.remaining),
  };
}

function couponProvider(base, env, name) {
  return async (uid) => {
    const coupon = process.env[env];
    if (!coupon) return null;
    const { data } = await fetchJson(`${base}/api/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uid, coupon, region: 'IND' }),
    });
    if (data.success !== true) fail(data.message || data.status || `${name} rejected the request`);
    return normalize({ name }, data);
  };
}

function genericNode(base, key, name, timeoutMs = TIMEOUT_MS) {
  return async (uid) => {
    let url = `${base.replace(/\/$/, '')}/like?uid=${encodeURIComponent(uid)}&server_name=ind`;
    if (key) url += `&key=${encodeURIComponent(key)}`;
    const { data } = await fetchJson(url, {}, timeoutMs);
    const okStatus = Number(data.status) === 1 || data.success === true;
    if (!okStatus) fail(data.message || data.error || 'API rejected the request');
    return normalize({ name }, data);
  };
}

// Env-configured custom node (any schema-compatible /like API).
const envGeneric = genericNode(
  process.env.LIKE_API_BASE || '',
  process.env.LIKE_API_KEY || '',
  'Bot Pool Node'
);
async function generic(uid) {
  if (!process.env.LIKE_API_BASE) return null;
  return envGeneric(uid);
}

// Provider-PUBLISHED free endpoints (keys shared publicly by their owners in
// telegram @shareapifree for anyone to use). These free VPS nodes are flaky —
// they sleep/die and come back — so they run as last-resort fallbacks with a
// short timeout. If any one revives, the site works with zero config.
// PrimeJack free deployment (mrjackff/FreeFire-Like-API) — GET /like?uid=
// auto-detects the player's region, so we surface the ACTUAL server used.
async function primejack(uid) {
  const { data } = await fetchJson(
    `https://freefirelikev2.vercel.app/like?uid=${encodeURIComponent(uid)}`, {}, 10000
  );
  if (Number(data.status) !== 1) fail(data.message || data.error || 'PrimeJack node rejected the request');
  const res = normalize({ name: 'Free Node · PrimeJack' }, data);
  if (data.server_used) res.provider = `Free Node · PrimeJack (${data.server_used})`;
  return res;
}

const FALLBACK_NODES = [
  { name: 'Free Node · Arafat', run: genericNode('http://api.arafatcodex.xyz:5004', 'FREE7DAYS', 'Free Node · Arafat', 6000) },
  { name: 'Free Node · Arafat 2', run: genericNode('http://api.arafatcodex.xyz:6112', 'FREE3DAYS', 'Free Node · Arafat 2', 6000) },
  { name: 'Free Node · IP Pool', run: genericNode('http://159.195.243.172:5007', 'free', 'Free Node · IP Pool', 6000) },
  { name: 'Free Node · Freesrv', run: genericNode('http://freefirelike.freesrv.com/api', '68755', 'Free Node · Freesrv', 6000) },
  { name: 'Free Node · PrimeJack', run: primejack },
];

const PROVIDERS = [
  { name: 'FFC Likes', envs: ['FF_LIKES_API_KEY'], run: ffcLikes },
  { name: 'EMON AXC', envs: ['EMON_API_KEY'], run: emon },
  { name: 'Fentas LikeBot', envs: ['FENTAS_USERNAME', 'FENTAS_API_KEY'], run: fentas },
  { name: 'FFLike India', envs: ['FFLIKES_INDIA_COUPON'], run: couponProvider('https://fflikesindia.xyz', 'FFLIKES_INDIA_COUPON', 'FFLike India') },
  { name: 'ThoryxFF', envs: ['FFLIKE_COUPON'], run: couponProvider('https://fflike.in', 'FFLIKE_COUPON', 'ThoryxFF') },
  { name: 'Custom Bot Node', envs: ['LIKE_API_BASE'], run: generic },
];

function configuredProviders() {
  return PROVIDERS.filter((p) => p.envs.every((e) => !!process.env[e]));
}

async function sendLikes(uid) {
  const pool = [...configuredProviders(), ...FALLBACK_NODES];
  const errors = [];
  for (const p of pool) {
    try {
      const result = await p.run(uid);
      if (result && result.ok) return result;
    } catch (err) {
      errors.push(`${p.name}: ${err.message}`);
    }
  }
  const e = new Error(errors.join(' | ') || 'All providers failed');
  e.code = 'ALL_FAILED';
  e.noConfigured = configuredProviders().length === 0;
  throw e;
}

module.exports = { sendLikes, configuredProviders, PROVIDERS, FALLBACK_NODES };
