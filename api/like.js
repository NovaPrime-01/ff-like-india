// POST /api/like  { "uid": "1234567890" }
// India (IND) server only — region is hard-locked, never taken from the client.
const { sendLikes } = require('./_lib/providers');

const UID_RE = /^\d{6,15}$/;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 10; // requests per IP per minute (soft guard, serverless-local)
const UID_COOLDOWN_MS = 45_000;

const ipHits = new Map(); // ip -> [timestamps]
const uidLast = new Map(); // uid -> last success ts

function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}

function rateLimited(ip) {
  const now = Date.now();
  const hits = (ipHits.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS);
  hits.push(now);
  ipHits.set(ip, hits);
  return hits.length > RATE_MAX;
}

module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, code: 'METHOD', message: 'POST only' });
  }

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  const uid = String(body?.uid ?? '').replace(/\s+/g, '');

  if (!UID_RE.test(uid)) {
    return res.status(400).json({
      ok: false, code: 'BAD_UID',
      message: 'Galat UID hai. Sirf numbers daalo (6–15 digits) — Free Fire profile ka UID.',
    });
  }

  if (rateLimited(clientIp(req))) {
    return res.status(429).json({
      ok: false, code: 'RATE_LIMIT',
      message: 'Thoda ruk jao — bahut saare requests ho gaye. 1 minute baad try karo.',
    });
  }

  const last = uidLast.get(uid) || 0;
  if (Date.now() - last < UID_COOLDOWN_MS) {
    return res.status(409).json({
      ok: false, code: 'COOLDOWN',
      message: 'Is UID par abhi-abhi likes bheje hain. 45 seconds baad dobara try karo.',
    });
  }

  try {
    const result = await sendLikes(uid);
    uidLast.set(uid, Date.now());
    return res.status(200).json({
      ok: true,
      region: 'IND',
      uid: result.uid || uid,
      nickname: result.nickname,
      likesBefore: result.likesBefore,
      likesAfter: result.likesAfter,
      likesGiven: result.likesGiven,
      provider: result.provider,
      limitReached: !!result.limitReached,
      creditsRemaining: result.creditsRemaining ?? null,
      sentAt: new Date().toISOString(),
    });
  } catch (err) {
    if (err.code === 'NOT_FOUND') {
      return res.status(404).json({
        ok: false, code: 'NOT_FOUND',
        message: 'Ye UID India (IND) server par nahi mila. UID dhyaan se check karke dobara daalo — sirf IND accounts par likes jayenge.',
      });
    }
    const noPaid = err.noConfigured;
    return res.status(502).json({
      ok: false, code: err.code || 'UPSTREAM',
      message: err.code === 'ALL_FAILED'
        ? (noPaid
            ? 'Saare free bot nodes abhi down hain — free servers kabhi-kabhi so jate hain, thodi der baad try karo. (Owner API key lagate hi ye pakka chalega.)'
            : 'Likes nahi bhej paye — saare bot nodes busy/failed hain. Thodi der baad try karo.')
        : err.message,
      detail: err.code === 'ALL_FAILED' ? err.message : undefined,
    });
  }
};
