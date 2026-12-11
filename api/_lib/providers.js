// Provider pool — each entry is one upstream "bot service" that actually
// holds the Free Fire guest-bot accounts and sends the likes.
// Configure any of them via Vercel env vars (see .env.example). The first
// provider that succeeds wins; failures fall through to the next one.

const TIMEOUT_MS = 25000;

async function fetchJson(url, options = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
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

async function generic(uid) {
  const base = (process.env.LIKE_API_BASE || '').replace(/\/$/, '');
  if (!base) return null;
  let url = `${base}/like?uid=${encodeURIComponent(uid)}&server_name=ind`;
  if (process.env.LIKE_API_KEY) url += `&key=${encodeURIComponent(process.env.LIKE_API_KEY)}`;
  const { data } = await fetchJson(url);
  const okStatus = Number(data.status) === 1 || data.success === true;
  if (!okStatus) fail(data.message || data.error || 'Generic API rejected the request');
  return normalize({ name: 'Bot Pool Node' }, data);
}

const PROVIDERS = [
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
  const pool = configuredProviders();
  if (pool.length === 0) {
    const e = new Error('No like provider configured. Add an API key/coupon in the server environment (see README).');
    e.code = 'NO_PROVIDER';
    throw e;
  }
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
  throw e;
}

module.exports = { sendLikes, configuredProviders, PROVIDERS };
