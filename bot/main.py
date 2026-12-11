"""
Free Fire Like Bot — India (IND) server only.
Clean rewrite of itz-paglu/Free-Fire-Like-Bot with all glitches fixed:
  1. Original crashed on startup (SyntaxError: OWNER_ID placeholder text).
  2. Original called a placeholder API domain that never existed.
  3. Original hid its main() inside a double-obfuscated exec() blob.
  4. Original used deprecated datetime.utcnow() + UTC reset.
  5. Original accepted any region; this bot is locked to IND.
Everything configurable via environment variables — see .env.example.
Original idea & credit: Tarikul Islam (https://t.me/paglu_dev, @itzpaglu)
"""
import html
import logging
import os
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import requests
import telebot
from flask import Flask, jsonify, request
from telebot.types import InlineKeyboardButton, InlineKeyboardMarkup

logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
logger = logging.getLogger(__name__)

# === CONFIG (env-driven, sane defaults, no crash on missing values) ===
BOT_TOKEN = os.getenv("BOT_TOKEN", "")
if not BOT_TOKEN:
    logger.error("BOT_TOKEN env var missing — bot cannot start.")
    sys.exit(1)

LIKE_API_BASE = os.getenv("LIKE_API_BASE", "").rstrip("/")          # e.g. https://autolike-api-frexy.vercel.app
LIKE_API_KEY = os.getenv("LIKE_API_KEY", "")                        # optional `key` param for the upstream API
REQUIRED_CHANNELS = [c.strip() for c in os.getenv("REQUIRED_CHANNELS", "").split(",") if c.strip()]
GROUP_JOIN_LINK = os.getenv("GROUP_JOIN_LINK", "")
OWNER_USERNAME = os.getenv("OWNER_USERNAME", "@owner")
REGION = "IND"                                                      # hard-locked: India server only
IST = ZoneInfo("Asia/Kolkata")

try:
    OWNER_ID = int(os.getenv("OWNER_ID", "0") or "0")
except ValueError:
    OWNER_ID = 0
    logger.warning("OWNER_ID is not a number — owner commands disabled.")

DAILY_LIMIT = int(os.getenv("DAILY_LIMIT", "1"))                    # requests/day per user (owner unlimited)

bot = telebot.TeleBot(BOT_TOKEN)
app = Flask(__name__)

# In-memory usage tracker: user_id -> {"used": int, "date": date(IST)}
like_tracker: dict[int, dict] = {}
_tracker_lock = threading.Lock()


def ist_today():
    return datetime.now(IST).date()


def reset_limits():
    """Clear the tracker every day at 00:00 IST."""
    while True:
        now = datetime.now(IST)
        midnight = now.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=1)
        time.sleep((midnight - now).total_seconds())
        with _tracker_lock:
            like_tracker.clear()
        logger.info("Daily limits reset (00:00 IST).")


threading.Thread(target=reset_limits, daemon=True).start()


# === HELPERS ===
def is_user_in_channel(user_id: int) -> bool:
    if not REQUIRED_CHANNELS:
        return True
    try:
        for channel in REQUIRED_CHANNELS:
            member = bot.get_chat_member(channel, user_id)
            if member.status not in ("member", "administrator", "creator"):
                return False
        return True
    except Exception as e:  # bot not admin in channel etc. — don't lock everyone out silently
        logger.error("Join check failed for %s: %s", user_id, e)
        return False


def join_markup():
    markup = InlineKeyboardMarkup()
    for channel in REQUIRED_CHANNELS:
        markup.add(InlineKeyboardButton(f"🔗 Join {channel}", url=f"https://t.me/{channel.lstrip('@')}"))
    return markup


def call_api(uid: str) -> dict:
    """Call the configured like-API. Returns the upstream JSON dict."""
    if not LIKE_API_BASE:
        return {"error": "LIKE_API_BASE env var not set on the server."}
    url = f"{LIKE_API_BASE}/like?uid={uid}&server_name=ind"
    if LIKE_API_KEY:
        url += f"&key={LIKE_API_KEY}"
    try:
        r = requests.get(url, timeout=25)
    except requests.RequestException as e:
        logger.error("Upstream API request failed: %s", e)
        return {"error": "API unreachable. Please try again later."}
    try:
        return r.json()
    except ValueError:
        return {"error": "Invalid response from the like API."}


def usage_for(user_id: int) -> dict:
    with _tracker_lock:
        u = like_tracker.get(user_id)
        if u is None or u["date"] != ist_today():
            u = {"used": 0, "date": ist_today()}
            like_tracker[user_id] = u
        return u


def user_limit(user_id: int) -> int:
    return 999_999_999 if user_id == OWNER_ID else DAILY_LIMIT


def esc(v) -> str:
    return html.escape(str(v))


# === FLASK (health + webhook) ===
@app.route("/")
def home():
    return jsonify(status="Bot is running", bot="Free Fire Likes Bot (IND)", health="OK")


@app.route("/health")
def health():
    return jsonify(status="healthy"), 200


@app.route("/webhook", methods=["POST"])
def webhook():
    secret = os.getenv("WEBHOOK_SECRET", "")
    if secret and request.headers.get("X-Telegram-Bot-Api-Secret-Token") != secret:
        return "", 403
    try:
        update = telebot.types.Update.de_json(request.get_data().decode("UTF-8"))
        bot.process_new_updates([update])
        return "", 200
    except Exception as e:
        logger.error("Webhook error: %s", e)
        return "", 500


# === TELEGRAM COMMANDS ===
@bot.message_handler(commands=["start"])
def start_command(message):
    if not is_user_in_channel(message.from_user.id):
        bot.reply_to(message, "📢 <b>Channel membership required</b>\nPehle required channels join karo:",
                     reply_markup=join_markup(), parse_mode="HTML")
        return
    bot.reply_to(
        message,
        "✅ <b>Verified!</b> Apna Free Fire UID bhejo likes ke liye.\n\n"
        "Format: <code>/like ind &lt;UID&gt;</code>\n"
        "Example: <code>/like ind 1234567890</code>\n"
        "Sirf <b>India (IND)</b> server chalega. 🇮🇳",
        parse_mode="HTML",
    )


@bot.message_handler(commands=["like"])
def handle_like(message):
    user_id = message.from_user.id
    args = message.text.split()

    # Accept both `/like <uid>` and legacy `/like ind <uid>` — region stays IND.
    uid = None
    if len(args) == 2 and args[1].isdigit():
        uid = args[1]
    elif len(args) == 3 and args[1].lower() == "ind" and args[2].isdigit():
        uid = args[2]
    if uid is None or not (6 <= len(uid) <= 15):
        bot.reply_to(message, "❌ Sahi format: <code>/like ind &lt;UID&gt;</code> (sirf India server)",
                     parse_mode="HTML")
        return

    if not is_user_in_channel(user_id):
        bot.reply_to(message, "❌ Pehle required channels join karo:", reply_markup=join_markup())
        return

    threading.Thread(target=process_like, args=(message, uid), daemon=True).start()


def process_like(message, uid: str):
    user_id = message.from_user.id
    usage = usage_for(user_id)
    limit = user_limit(user_id)
    if usage["used"] >= limit:
        bot.reply_to(message, "⚠️ Aaj ka daily limit khatam. Kal 00:00 IST par reset hoga.")
        return

    processing = bot.reply_to(message, "⏳ Please wait… Sending likes to IND server…")
    data = call_api(uid)

    if "error" in data:
        _edit_or_send(processing, message, f"⚠️ {data['error']}")
        return

    ok = data.get("status") == 1 or data.get("success") is True
    if not ok:
        _edit_or_send(processing, message,
                      "❌ UID ne aaj ke max likes already le liye hain, ya UID galat/server IND nahi hai. "
                      "Kal dobara try karo ya UID check karo.")
        return

    with _tracker_lock:
        usage["used"] += 1
        remaining = limit - usage["used"]

    before = data.get("LikesbeforeCommand", data.get("likes_before", "N/A"))
    after = data.get("LikesafterCommand", data.get("likes_after", "N/A"))
    given = data.get("LikesGivenByAPI", data.get("LikesGiven", data.get("likes_added", "N/A")))
    text = (
        "✅ <b>Likes bhej diye!</b>\n\n"
        f"👤 <b>Name:</b> {esc(data.get('PlayerNickname', data.get('player', 'N/A')))}\n"
        f"🆔 <b>UID:</b> <code>{esc(data.get('UID', uid))}</code>\n"
        f"🌍 <b>Server:</b> IND 🇮🇳\n"
        f"🤡 <b>Likes pehle:</b> {esc(before)}\n"
        f"📈 <b>Mile:</b> {esc(given)}\n"
        f"🗿 <b>Likes ab:</b> {esc(after)}\n"
        f"🔐 <b>Bachi requests aaj:</b> {remaining if limit < 1000 else 'Unlimited'}"
    )
    _edit_or_send(processing, message, text)


def _edit_or_send(processing_msg, original, text):
    try:
        bot.edit_message_text(chat_id=processing_msg.chat.id,
                              message_id=processing_msg.message_id,
                              text=text, parse_mode="HTML")
    except Exception:
        bot.reply_to(original, text, parse_mode="HTML")


@bot.message_handler(commands=["remain"])
def remain_command(message):
    if message.from_user.id != OWNER_ID:
        return
    lines = ["📊 <b>Remaining daily requests (IST):</b>"]
    with _tracker_lock:
        items = list(like_tracker.items())
    if not items:
        lines.append("❌ Aaj kisi ne use nahi kiya.")
    for uid_, u in items:
        lim = user_limit(uid_)
        lim_s = "Unlimited" if lim > 1000 else str(lim)
        lines.append(f"👤 <code>{uid_}</code> ➜ {u['used']}/{lim_s}")
    bot.reply_to(message, "\n".join(lines), parse_mode="HTML")


@bot.message_handler(commands=["help"])
def help_command(message):
    owner_extra = "\n👑 <b>Owner:</b> <code>/remain</code> — usage stats\n" if message.from_user.id == OWNER_ID else ""
    bot.reply_to(
        message,
        "📖 <b>Commands</b>\n\n"
        "❤️ <code>/like ind &lt;UID&gt;</code> — IND profile par likes bhejo\n"
        "🔰 <code>/start</code> — verify\n"
        "🆘 <code>/help</code> — ye menu\n"
        f"{owner_extra}\n📞 Support: {esc(OWNER_USERNAME)}\n"
        "<i>Original bot idea: @itzpaglu · @paglu_dev</i>",
        parse_mode="HTML",
    )


@bot.message_handler(commands=["start", "like", "help", "remain"])
def _noop(message):
    pass  # explicit handlers above already ran


# === MAIN ===
def set_webhook() -> bool:
    webhook_url = os.getenv("WEBHOOK_URL", "").rstrip("/")
    if not webhook_url:
        return False
    if not webhook_url.endswith("/webhook"):
        webhook_url += "/webhook"
    kwargs = {}
    if os.getenv("WEBHOOK_SECRET"):
        kwargs["secret_token"] = os.environ["WEBHOOK_SECRET"]
    bot.set_webhook(url=webhook_url, **kwargs)
    logger.info("Webhook set: %s", webhook_url)
    return True


if __name__ == "__main__":
    port = int(os.getenv("PORT", "5000"))
    if os.getenv("WEBHOOK_URL"):
        if not set_webhook():
            logger.error("Webhook setup failed, exiting.")
            sys.exit(1)
        app.run(host="0.0.0.0", port=port, debug=False)
    else:
        threading.Thread(target=lambda: app.run(host="0.0.0.0", port=port, debug=False), daemon=True).start()
        logger.info("Polling mode (dev). Health server on port %s.", port)
        bot.infinity_polling(timeout=60, long_polling_timeout=60, skip_pending=True)
