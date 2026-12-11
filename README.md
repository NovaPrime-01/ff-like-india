# 🔥 FF Like India — Free Fire Likes Bot Website (IND only) 🇮🇳

UID daalo → bot pool IND server par profile ko like karta hai → before/after counts screen par.
Website + serverless backend Vercel par, saath me original repo ka **fixed Telegram bot** (`bot/`).

Live site: **https://ff-like-india.vercel.app** · GitHub: https://github.com/NovaPrime-01/ff-like-india

---

## 🧹 Original repo (itz-paglu/Free-Fire-Like-Bot) ke glitches — audit + fixes

| # | Glitch original me | Asar | Is repo me fix |
|---|---|---|---|
| 1 | `OWNER_ID = your tg user id (integer)` — placeholder text, valid Python hi nahi | **Bot startup par hi SyntaxError se crash** | env `OWNER_ID` se int parse, default 0 (owner commands off, crash nahi) |
| 2 | `call_api()` me `https://your-free-fire-like-api-domain/...` placeholder URL | Likes kabhi ja hi nahi sakte the | env `LIKE_API_BASE` + `LIKE_API_KEY`; na ho to saaf error message |
| 3 | `REQUIRED_CHANNELS = ["@your channel username"]`, group link placeholder | Join-check hamesha fail / galat link | env `REQUIRED_CHANNELS` (comma list); khaali = check skip |
| 4 | End me double-layer **obfuscated `exec(zlib+base85+xor)`** payload ("protected section") | Code audit nahi ho sakta; main()/webhook chupa hua tha | Payload decode karke readable webhook/main me likha — koi `exec` nahi |
| 5 | `datetime.utcnow()` (deprecated) + reset 00:00 **UTC** | India users ke liye galat reset time; Python 3.13 warning | `zoneinfo Asia/Kolkata`, reset **00:00 IST** |
| 6 | Koi bhi region accept hota tha (`/like bd ...`) | Galat server ke UID par fail/galat result | **IND hard-lock** — `/like <uid>` ya `/like ind <uid>` dono IND par |
| 7 | Player nickname seedha Markdown me | Naam me `_`/`*` ho to pura message toot jata tha | HTML parse mode + `html.escape` |
| 8 | Tracker par thread-safety nahi, bare `except:` | Race conditions, chupe hue errors | Lock + specific exception handling |
| 9 | Webhook par koi secret check nahi | Koi bhi fake update bhej sakta tha | Optional `WEBHOOK_SECRET` via `X-Telegram-Bot-Api-Secret-Token` |

Original bot ka idea/credit: **Tarikul Islam — [@itzpaglu](https://t.me/itzpaglu) · [@paglu_dev](https://t.me/paglu_dev)** 🙏

---

## 🌐 Website kaise kaam karti hai

```
Browser (public/) ──POST /api/like {uid}──▶ Vercel Function (api/like.js)
                                              │  UID validate (6–15 digits)
                                              │  rate-limit + per-UID cooldown
                                              ▼
                                   Provider pool (api/_lib/providers.js)
                                   EMON → Fentas → FFIndia coupon → ThoryxFF → Custom base
                                              │  pehla success jeet'ta hai
                                              ▼
                                   Normalized result → frontend card
```

### Provider pool (env se configure — `.env.example` dekho)

| Env var | Provider | Notes |
|---|---|---|
| `FF_LIKES_API_KEY` | [developers.freefirecommunity.com](https://developers.freefirecommunity.com/en/docs) — FFC Likes ⭐ | `GET /api/v1/likes?region=ind&uid=` · 1 credit/request · credits & key kabhi expire nahi · pack dashboard se |
| `EMON_API_KEY` | [api.freefirelike.com](https://api.freefirelike.com/docs) — EMON AXC | `GET /like?key=&uid=` |
| `FENTAS_USERNAME` + `FENTAS_API_KEY` | [fflike.fentas.com](https://fflike.fentas.com) — LikeBotAPI | `GET /api/like?...&like=100` |
| `FFLIKES_INDIA_COUPON` | fflikesindia.xyz | `POST /api/send {uid, coupon, region:"IND"}` |
| `FFLIKE_COUPON` | fflike.in (ThoryxFF) | `POST /api/send {uid, coupon, region:"IND"}` |
| `LIKE_API_BASE` (+ opt. `LIKE_API_KEY`) | Koi bhi schema-compatible API | `GET {base}/like?uid=&server_name=ind` |

> **Sach ye hai:** koi permanent free keyless like-API zinda nahi rehti (frexy, freesrv, freefirelikebotapi — sab dead mile). Isliye pool banaya hai: jis din koi ek key/coupon lag gaya, site turant "working" ho jayegi. Bina key ke site **standby** dikhati hai — fake success kabhi nahi.

### 🔧 Self-hosted backend (`backend/`) — LIVE
Apna khud ka IND bot-pool backend deploy hai (`backend-lemon-five-57.vercel.app`) jo
Garena guest accounts se JWT **khud mint** karta hai (OB55 flow: guest grant →
MajorLogin with `X-GA-SV: 1`, dead `jwt-maker` ko bypass karke). Guest credentials
sirf `IND_CONFIG` env var me hain (git me nahi). Site ka `LIKE_API_BASE` is backend
par set hai — pool online hai. Redeploy: `cd backend && vercel deploy --prod`.

### 🎯 Likes activate karna (1 minute)

1. Kisi ek provider se free/paid key ya coupon lo (links upar).
2. Vercel → Project → **Settings → Environment Variables** → wo value daalo → Redeploy.
3. Header pill **"Bot Pool Online"** ho jayega. Bas — likes live!

---

## 🤖 Telegram bot (`bot/`)

```bash
cd bot
pip install -r requirements.txt
BOT_TOKEN=... LIKE_API_BASE=https://your-api ... python main.py
```

Commands: `/start` · `/like ind <UID>` (ya sirf `/like <UID>`) · `/help` · `/remain` (owner)
Polling dev mode me default; `WEBHOOK_URL` set karo to webhook mode (Render/Railway/VPS).

## 🚀 Deploy

- **Website:** is repo ko Vercel par import karo (framework: Other, root `ff-like-india`).
  Build command ki zaroorat nahi — `public/` static + `api/*.js` functions auto-deploy hote hain.
- **Bot:** `bot/requirements.txt` ke saath kisi Python host (Render free tier/`render.yaml` style) par.

## ⚠️ Disclaimer

Fan-made unofficial tool. Free Fire™ Garena ka trademark hai; Garena se iska koi sambandh nahi.
Site kabhi password nahi mangti. Likes upstream bot-pool APIs se jate hain — unki availability/limits unhi ke haath me hai.
