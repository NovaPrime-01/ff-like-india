"""
FF Like India — IND bot-pool backend (Flask, Vercel Python).

Mints Garena guest JWTs directly (OAuth guest grant -> MajorLogin, OB55 flow)
and sends profile likes to the India cluster. Guest credentials come from the
IND_CONFIG env var (JSON list of {"uid","password"}), never from git.

Flow (verified working 2026-12-11):
  1. POST https://ffmconnect.live.gop.garenanow.com/oauth/guest/token/grant
  2. POST https://loginbp.ggblueshark.com/MajorLogin
     payload = generic protobuf fields 22=open_id, 23="4", 29=access_token,
     77="4", 99="4", AES-128-CBC encrypted, headers incl. X-GA-SV: 1, OB55.
     Response scanned for protobuf offset where field1=accountId (number)
     and field8=JWT (starts "eyJ").  -> token + lockRegion + serverUrl
  3. LikeProfile / GetPlayerPersonalShow against the IND cluster serverUrl.
"""
import gzip
import io
import json
import logging
import os
import time
from concurrent.futures import ThreadPoolExecutor

import requests
from Crypto.Cipher import AES
from Crypto.Util.Padding import pad
from flask import Flask, jsonify, request

from pb2 import like_count_pb2, like_pb2, uid_generator_pb2

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = Flask(__name__)

AES_KEY = b"Yg&tc%DEuh6%Zc^8"
AES_IV = b"6oyZDr22E3ychjM%"
CLIENT_SECRET = "2ee44819e9b4598845141067b281621874d0d5d7af9d8f7e00c1e54715b7d1e3"
GRANT_URL = "https://ffmconnect.live.gop.garenanow.com/oauth/guest/token/grant"
LOGIN_URL = "https://loginbp.ggblueshark.com/MajorLogin"
UNITY_UA = "Dalvik/2.1.0 (Linux; U; Android 13; A063 Build/TKQ1.221220.001)"
MSDK_UA = "GarenaMSDK/4.0.19P9(A063 ;Android 13;en;IN;)"
RELEASE = "OB55"
DEFAULT_SERVER = "https://client.ind.freefiremobile.com"
TOKEN_TTL = 7 * 3600  # JWT ttl is 8h; refresh at 7h

_cache = {"tokens": [], "server": None, "expires": 0}


# ---------- generic protobuf helpers ----------
def _varint(n):
    out = bytearray(); v = int(n)
    while v > 0x7F:
        out.append((v & 0x7F) | 0x80); v //= 128
    out.append(v)
    return bytes(out)


def _field_str(f, s):
    b = s.encode() if isinstance(s, str) else s
    return _varint((f << 3) | 2) + _varint(len(b)) + b


def _read_varint(buf, i):
    result = 0; shift = 0
    while True:
        b = buf[i]; i += 1
        result |= (b & 0x7F) << shift
        if not (b & 0x80): break
        shift += 7
        if shift > 63: raise ValueError("varint too long")
    return result, i


def decode_at(buf, offset):
    result = {}; pos = offset
    while pos < len(buf):
        try:
            key, pos = _read_varint(buf, pos)
        except Exception:
            return None
        fno, wt = key >> 3, key & 7
        if fno == 0: return None
        try:
            if wt == 0:
                v, pos = _read_varint(buf, pos); result.setdefault(fno, []).append(v)
            elif wt == 2:
                ln, pos = _read_varint(buf, pos)
                if pos + ln > len(buf): return None
                result.setdefault(fno, []).append(buf[pos:pos + ln]); pos += ln
            elif wt == 5:
                if pos + 4 > len(buf): return None
                result.setdefault(fno, []).append(buf[pos:pos + 4]); pos += 4
            elif wt == 1:
                if pos + 8 > len(buf): return None
                result.setdefault(fno, []).append(buf[pos:pos + 8]); pos += 8
            else:
                return None
        except Exception:
            return None
    return result


def _first(fields, f):
    v = fields.get(f)
    return v[0] if v else None


def _aes_encrypt(data: bytes) -> bytes:
    return AES.new(AES_KEY, AES.MODE_CBC, AES_IV).encrypt(pad(data, 16))


# ---------- JWT minting ----------
def _grant(uid, password):
    r = requests.post(
        GRANT_URL,
        data={"uid": uid, "password": password, "response_type": "token",
              "client_type": "2", "client_secret": CLIENT_SECRET, "client_id": "100067"},
        headers={"User-Agent": MSDK_UA, "Connection": "Keep-Alive", "Accept-Encoding": "gzip"},
        timeout=20,
    )
    r.raise_for_status()
    try:
        d = r.json()
    except Exception:
        d = json.loads(r.content.decode("utf-8", "ignore"))
    return d.get("access_token", ""), d.get("open_id", "")


def _txt(v):
    if isinstance(v, bytes):
        return v.decode("utf-8", "ignore")
    return str(v) if v is not None else ""


def _major_login(access_token, open_id):
    plain = b"".join([
        _field_str(22, str(open_id)), _field_str(23, "4"),
        _field_str(29, access_token), _field_str(77, "4"), _field_str(99, "4"),
    ])
    r = requests.post(
        LOGIN_URL, data=_aes_encrypt(plain),
        headers={"User-Agent": UNITY_UA, "X-GA": "v1 1", "X-GA-SV": "1",
                 "Content-Type": "application/x-www-form-urlencoded",
                 "Accept-Encoding": "gzip", "Authorization": "Bearer",
                 "X-Unity-Version": "2018.4.11f1", "ReleaseVersion": RELEASE},
        timeout=30,
    )
    if r.status_code != 200:
        raise RuntimeError(f"MajorLogin HTTP {r.status_code}")
    body = r.content
    for offset in range(0, min(1024, len(body))):
        cand = decode_at(body, offset)
        if cand:
            f1, f8 = _first(cand, 1), _first(cand, 8)
            if isinstance(f1, int) and isinstance(f8, bytes) and len(f8) > 40 and f8[:3] == b"eyJ":
                server = _txt(_first(cand, 10))
                if not server.startswith("http"):
                    server = DEFAULT_SERVER
                return f8.decode(), _txt(_first(cand, 2)), server
    raise RuntimeError("JWT not found in MajorLogin response")


def _load_creds():
    raw = os.getenv("IND_CONFIG", "")
    if raw:
        try:
            return json.loads(raw)
        except Exception as e:
            logger.error("IND_CONFIG parse failed: %s", e)
    try:  # local dev fallback
        with open(os.path.join(os.path.dirname(__file__), "config", "ind_config.json"), encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return []


def _mint_one(cred):
    try:
        at, oid = _grant(cred["uid"], cred["password"])
        if not at or not oid:
            return None
        jwt, lock, server = _major_login(at, oid)
        if lock and lock != "IND":
            return None
        return jwt, server.rstrip("/")
    except Exception as e:
        logger.warning("mint failed for a guest account: %s", str(e)[:120])
        return None


def get_tokens():
    now = time.time()
    if _cache["tokens"] and _cache["expires"] > now:
        return _cache["tokens"], _cache["server"]
    creds = _load_creds()
    tokens, server = [], None
    if creds:
        with ThreadPoolExecutor(max_workers=25) as ex:
            for res in ex.map(_mint_one, creds):
                if res:
                    tokens.append(res[0])
                    server = server or res[1]
    _cache.update(tokens=tokens, server=server or DEFAULT_SERVER, expires=now + TOKEN_TTL)
    logger.info("Minted %d IND tokens (server=%s)", len(tokens), _cache["server"])
    return tokens, _cache["server"]


# ---------- game cluster calls ----------
def _game_headers(token):
    return {
        "User-Agent": UNITY_UA, "Connection": "Keep-Alive", "Accept-Encoding": "gzip",
        "X-Unity-Version": "2018.4.11f1", "X-GA": "v1 1", "ReleaseVersion": RELEASE,
        "Content-Type": "application/x-www-form-urlencoded",
        "Authorization": f"Bearer {token}",
    }


def _uid_payload(uid):
    msg = uid_generator_pb2.uid_generator()
    msg.saturn_ = int(uid); msg.garena = 1
    return _aes_encrypt(msg.SerializeToString())


def _info(uid, token, server):
    try:
        r = requests.post(f"{server}/GetPlayerPersonalShow", data=_uid_payload(uid),
                          headers=_game_headers(token), timeout=15)
        if r.status_code != 200:
            return None
        info = like_count_pb2.Info()
        info.ParseFromString(r.content)
        return info.AccountInfo
    except Exception as e:
        logger.warning("info failed: %s", str(e)[:120])
        return None


def _send_one(uid, token, server, payload):
    try:
        r = requests.post(f"{server}/LikeProfile", data=payload,
                          headers=_game_headers(token), timeout=15)
        return r.status_code == 200
    except Exception:
        return False


# ---------- routes ----------
@app.route("/")
def home():
    return jsonify(message="FF Like India bot-pool backend (IND)", credits="FFLikeIndia")


@app.route("/health-check")
def health_check():
    tokens, server = get_tokens()
    return jsonify(status="healthy" if tokens else "degraded",
                   servers={"IND": bool(tokens)}, tokens=len(tokens),
                   server=server, credits="FFLikeIndia")


@app.route("/like", methods=["GET"])
def like_player():
    uid = (request.args.get("uid") or "").strip()
    if not uid.isdigit() or not (6 <= len(uid) <= 15):
        return jsonify(error="Invalid UID", message="Valid numeric UID required",
                       status=400, credits="FFLikeIndia"), 400

    tokens, server = get_tokens()
    if not tokens:
        return jsonify(error="No bot tokens available", message="Bot pool warming up, try again shortly",
                       status=503, credits="FFLikeIndia"), 503

    before = _info(uid, tokens[0], server)
    if before is None:
        return jsonify(error="Player not found", message="Player not found on IND server",
                       status=404, credits="FFLikeIndia"), 404
    before_likes = int(before.Likes)
    player_name = before.PlayerNickname

    like_msg = like_pb2.like()
    like_msg.uid = int(uid); like_msg.region = "IND"
    payload = _aes_encrypt(like_msg.SerializeToString())

    with ThreadPoolExecutor(max_workers=25) as ex:
        list(ex.map(lambda t: _send_one(uid, t, server, payload), tokens))

    after_info = _info(uid, tokens[0], server)
    after_likes = int(after_info.Likes) if after_info else before_likes

    return jsonify({
        "player": player_name,
        "uid": uid,
        "likes_added": after_likes - before_likes,
        "likes_before": before_likes,
        "likes_after": after_likes,
        "server_used": "IND",
        "status": 1 if after_likes > before_likes else 2,
        "credits": "FFLikeIndia",
    })
