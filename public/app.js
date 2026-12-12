// FF Like India — frontend logic (no build step, plain JS)

const $ = (id) => document.getElementById(id);
const form = $('likeForm'), input = $('uidInput'), btn = $('sendBtn');
const stepsBox = $('steps'), resultBox = $('resultBox'), errorBox = $('errorBox');

const fmt = (n) => (n === null || n === undefined || n === '' ? '—' : Number(n).toLocaleString('en-IN'));

// ---- ember particles ----------------------------------------------------
(() => {
  const c = $('embers'); if (!c) return;
  const ctx = c.getContext('2d');
  let W, H, parts = [];
  const resize = () => { W = c.width = innerWidth; H = c.height = innerHeight; };
  resize(); addEventListener('resize', resize);
  for (let i = 0; i < 36; i++) parts.push({
    x: Math.random() * innerWidth, y: Math.random() * innerHeight,
    r: Math.random() * 2 + .6, s: Math.random() * .5 + .15, drift: Math.random() * .4 - .2,
  });
  (function loop() {
    ctx.clearRect(0, 0, W, H);
    for (const p of parts) {
      p.y -= p.s; p.x += p.drift;
      if (p.y < -4) { p.y = H + 4; p.x = Math.random() * W; }
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 7);
      ctx.fillStyle = 'rgba(255,140,50,.7)'; ctx.fill();
    }
    requestAnimationFrame(loop);
  })();
})();

// ---- local stats + history (localStorage only) --------------------------
const store = {
  get(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

function refreshStats() {
  const todayKey = 'ffli_totals_' + new Date().toISOString().slice(0, 10);
  const t = store.get(todayKey, { count: 0, likes: 0 });
  const all = store.get('ffli_totals_all', { count: 0, likes: 0 });
  $('statToday').textContent = t.count;
  $('statTotal').textContent = fmt(all.likes);
}

function addHistory(item) {
  const h = store.get('ffli_history', []);
  h.unshift(item);
  store.set('ffli_history', h.slice(0, 10));
  renderHistory();
}

function renderHistory() {
  const h = store.get('ffli_history', []);
  $('historySection').hidden = h.length === 0;
  $('historyList').innerHTML = h.map((x) =>
    `<li><span><strong>${escapeHtml(x.nickname || 'Player')}</strong> · UID ${escapeHtml(x.uid)} <small style="color:var(--mut)">${escapeHtml(x.when)}</small></span><span class="h-gain">+${fmt(x.given)} likes</span></li>`
  ).join('');
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---- pool status ---------------------------------------------------------
async function refreshStatus() {
  try {
    const r = await fetch('/api/health', { cache: 'no-store' });
    const d = await r.json();
    const pill = $('statusPill'), txt = $('statusText');
    if (d.poolOnline) {
      pill.dataset.state = 'online';
      txt.textContent = `Bot Pool Online · ${d.providersConfigured} node${d.providersConfigured > 1 ? 's' : ''}`;
      $('statPool').textContent = d.providersConfigured;
    } else {
      pill.dataset.state = 'standby';
      txt.textContent = 'Pool Standby — free nodes try honge';
      $('statPool').textContent = d.fallbackNodes ? d.fallbackNodes + ' free' : '0';
    }
  } catch {
    $('statusPill').dataset.state = 'standby';
    $('statusText').textContent = 'Status check failed';
  }
}

// ---- steps UI ------------------------------------------------------------
const STEP_ORDER = ['validate', 'connect', 'send', 'done'];
function paintSteps() {
  stepsBox.querySelectorAll('.step').forEach((el) => {
    const ico = el.querySelector('.step-ico');
    ico.textContent = el.classList.contains('done') ? '✓'
      : el.classList.contains('failed') ? '✗'
      : el.classList.contains('active') ? '…'
      : '';
  });
}
function setStep(name) {
  stepsBox.hidden = false;
  let reached = false;
  stepsBox.querySelectorAll('.step').forEach((el) => {
    el.classList.remove('active', 'done', 'failed');
    if (!reached && el.dataset.step === name) { el.classList.add('active'); reached = true; }
    else if (!reached) el.classList.add('done');
  });
  paintSteps();
}
function finishSteps(ok) {
  stepsBox.querySelectorAll('.step').forEach((el) => {
    if (ok) { el.classList.remove('active', 'failed'); el.classList.add('done'); }
    else if (el.classList.contains('active')) { el.classList.remove('active'); el.classList.add('failed'); }
  });
  paintSteps();
  setTimeout(() => { stepsBox.hidden = true; }, ok ? 1600 : 2800);
}

function showError(title, msg) {
  errorBox.hidden = false; resultBox.hidden = true;
  $('errorTitle').textContent = title;
  $('errorMsg').textContent = msg;
}
function showResult(d) {
  errorBox.hidden = true; resultBox.hidden = false;
  const badge = $('resultBadge');
  if (d.limitReached) {
    badge.textContent = '⚠️ Daily Limit';
    badge.className = 'result-badge warn';
  } else {
    badge.textContent = '✅ SUCCESS';
    badge.className = 'result-badge';
  }
  $('playerName').textContent = d.nickname || 'Player';
  $('playerAvatar').textContent = (d.nickname || 'FF').trim().slice(0, 2).toUpperCase();
  $('playerUid').textContent = d.uid;
  $('likesBefore').textContent = fmt(d.likesBefore);
  $('likesAfter').textContent = fmt(d.likesAfter);
  $('likesGiven').textContent = d.likesGiven === null || d.likesGiven === undefined ? '✓' : '+' + fmt(d.likesGiven);
  $('resultTime').textContent = new Date(d.sentAt || Date.now()).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  $('viaLine').textContent = (d.provider ? `Bot pool node: ${d.provider} · 🇮🇳 IND server` : '🇮🇳 IND server')
    + (d.limitReached ? ' · Is UID ne aaj ke max likes le liye hain — kal dobara try karo.' : '');
}

function countAnimation(el, to) {
  if (to === null || to === undefined) return;
  const start = performance.now(), dur = 700;
  (function tick(t) {
    const p = Math.min(1, (t - start) / dur);
    el.textContent = fmt(Math.round(to * (1 - Math.pow(1 - p, 3))));
    if (p < 1) requestAnimationFrame(tick);
  })(start);
}

$('pasteBtn').addEventListener('click', async () => {
  try {
    const t = await navigator.clipboard.readText();
    if (t) { input.value = t.replace(/\D/g, '').slice(0, 15); input.dispatchEvent(new Event('input')); }
  } catch { input.focus(); }
});

input.addEventListener('input', () => {
  input.value = input.value.replace(/[^\d]/g, '').slice(0, 15);
  input.classList.toggle('invalid', input.value.length > 0 && input.value.length < 6);
  $('uidHint').textContent = input.value.length >= 6
    ? '✅ UID sahi lag raha hai — "Likes Bhejo" dabao.'
    : 'UID profile ke naam ke neeche number hota hai. Sirf numbers — 6 se 15 digits.';
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const uid = input.value.trim();
  resultBox.hidden = true; errorBox.hidden = true;

  if (!/^\d{6,15}$/.test(uid)) {
    input.classList.add('invalid');
    showError('⚠️ Galat UID', 'Sirf numbers daalo (6–15 digits). Free Fire profile ke naam ke neeche jo number dikhta hai, wahi UID hai.');
    input.focus(); return;
  }
  input.classList.remove('invalid');
  btn.disabled = true;
  btn.querySelector('.cta-label').textContent = '⏳ Bhej rahe hain…';
  setStep('validate');

  try {
    await new Promise((r) => setTimeout(r, 350));
    setStep('connect');
    const resP = fetch('/api/like', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uid }),
    });
    setTimeout(() => setStep('send'), 500);
    const res = await resP;
    const data = await res.json().catch(() => ({}));

    if (!res.ok || !data.ok) {
      finishSteps(false);
      const titles = {
        BAD_UID: '⚠️ Galat UID',
        NOT_FOUND: '🔍 UID nahi mila',
        RATE_LIMIT: '🐢 Thoda slow',
        COOLDOWN: '⏳ Ruko zara',
        NO_PROVIDER: '🔌 Pool standby hai',
        UPSTREAM: '❌ Likes nahi gaye',
        ALL_FAILED: '❌ Likes nahi gaye',
      };
      showError(titles[data.code] || '⚠️ Kuch gadbad hai',
        data.message || 'Server se sahi jawab nahi aaya. Thodi der baad dobara try karo.');
      return;
    }

    setStep('done'); finishSteps(true);
    showResult(data);
    countAnimation($('likesGiven'), data.likesGiven);
    countAnimation($('likesAfter'), data.likesAfter);

    const todayKey = 'ffli_totals_' + new Date().toISOString().slice(0, 10);
    const t = store.get(todayKey, { count: 0, likes: 0 });
    t.count++; t.likes += Number(data.likesGiven) || 0; store.set(todayKey, t);
    const all = store.get('ffli_totals_all', { count: 0, likes: 0 });
    all.count++; all.likes += Number(data.likesGiven) || 0; store.set('ffli_totals_all', all);
    addHistory({
      nickname: data.nickname, uid: data.uid, given: data.likesGiven,
      when: new Date().toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }),
    });
    refreshStats();
    resultBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch {
    finishSteps(false);
    showError('📡 Network error', 'Server tak pahuch nahi paye. Internet check karke dobara try karo.');
  } finally {
    btn.disabled = false;
    btn.querySelector('.cta-label').textContent = '❤️ Likes Bhejo';
  }
});

refreshStats(); renderHistory(); refreshStatus();
setInterval(refreshStatus, 60000);
