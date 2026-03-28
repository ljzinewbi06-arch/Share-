// VLjnh 
import axios from "axios";
import { log } from "../../logger.js";

let _session = null;
let _refreshTimer = null;

async function fetchSession() {
    const res = await axios.get("https://downr.org/.netlify/functions/analytics", {
        headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            "Origin": "https://downr.org",
            "Referer": "https://downr.org/"
        },
        timeout: 15000
    });

    const raw = res.headers["set-cookie"];
    const list = Array.isArray(raw) ? raw : (raw ? [raw] : []);
    const line = list.find(c => c.startsWith("sess="));
    if (!line) throw new Error("[ORG] Không lấy được sess cookie");

    const cookieValue = line.split(";")[0];
    const b64 = cookieValue.replace("sess=", "").split(".")[0];

    let exp = Date.now() + 30 * 60 * 1000;
    try {
        const payload = JSON.parse(Buffer.from(b64, "base64").toString("utf-8"));
        if (payload.exp) exp = payload.exp;
    } catch {}

    return { cookie: cookieValue, exp };
}

async function ensureSession() {
    const now = Date.now();
    if (_session && _session.exp - now > 1 * 60 * 1000) return _session.cookie;

    _session = await fetchSession();

    if (_refreshTimer) clearTimeout(_refreshTimer);
    const delay = Math.max(_session.exp - Date.now() - 5 * 60 * 1000, 60_000);
    _refreshTimer = setTimeout(() => {
        fetchSession()
            .then(s => { _session = s; })
            .catch(e => { _session = null; log.warn(`[ORG] Auto-refresh lỗi: ${e.message}`); });
    }, delay);

   // log.info(`[ORG] Session mới — hết hạn ${new Date(_session.exp).toLocaleTimeString("vi-VN")} (refresh sau ${Math.round(delay / 60000)} phút)`);
    return _session.cookie;
}
const NXT_HEADERS = {
    "Content-Type": "application/json",
    "Origin": "https://downr.org",
    "Referer": "https://downr.org/",
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
};

async function _callNyt(cookie, url) {
    return axios.post(
        "https://downr.org/.netlify/functions/nyt",
        { url },
        {
            headers: { ...NXT_HEADERS, "Cookie": cookie },
            timeout: 30000,
            validateStatus: () => true   
        }
    );
}

export async function downrFetch(url) {
    let cookie = await ensureSession();
    let res = await _callNyt(cookie, url);
    if (res.status === 403) {
        const body = typeof res.data === "string" ? res.data : JSON.stringify(res.data);
        if (body.includes("user_retry_required") || body.includes("forbidden")) {
            log.warn("[ORG] 403 user_retry_required — reset session + retry");
            _session = null;
            cookie = await ensureSession();
            res = await _callNyt(cookie, url);
        }
    }
    if (res.status === 400) {
        const body400first = typeof res.data === "string" ? res.data : JSON.stringify(res.data);
        log.warn(`[ORG] 400 lần 1 — reset session + retry. Body: ${body400first.slice(0, 200)}`);
        _session = null;
        cookie = await ensureSession();
        res = await _callNyt(cookie, url);

        if (res.status === 400) {
            const body400 = typeof res.data === "string" ? res.data : JSON.stringify(res.data);
            log.warn(`[ORG] 400 lần 2. Body: ${body400.slice(0, 200)}`);
            const isUrlError = /url\s*(is\s*)?(invalid|not\s*supported)/i.test(body400)
                || /invalid\s*(or\s*not\s*supported)?\s*url/i.test(body400);
            if (isUrlError) throw new Error(`URL không được hỗ trợ hoặc không hợp lệ`);
            throw new Error(`ORG 400: ${body400.slice(0, 200)}`);
        }
    }

    if (res.status !== 200) {
        const errBody = typeof res.data === "string" ? res.data : JSON.stringify(res.data);
        throw new Error(`ORG ${res.status}: ${errBody.slice(0, 200)}`);
    }

    const data = res.data;
    if (!data || data.error) throw new Error(data?.error || "ORG trả về lỗi");
    if (!data.medias?.length) throw new Error("Không có media nào");
    return data;
}

const VIDEO_PRIO = ["hd_no_watermark", "no_watermark", "hd", "sd_no_watermark", "sd", "watermark"];
const AUDIO_PRIO = ["audio", "mp3", "m4a", "ogg"];
const IMAGE_EXTS = new Set(["jpg", "jpeg", "png", "webp", "gif"]);
const AUDIO_EXTS = new Set(["mp3", "m4a", "ogg", "flac", "wav"]);
const AUDIO_SOURCES = ["soundcloud", "spotify", "zingmp3", "mixcloud", "bandcamp"];

export function pickBestVideo(medias) {
    const vids = medias.filter(m => m.type === "video" || m.extension === "mp4" || m.extension === "webm");
    for (const q of VIDEO_PRIO) {
        const f = vids.find(m => m.quality === q);
        if (f) return f;
    }
    return vids[0] ?? null;
}

export function pickBestAudio(medias) {
    const auds = medias.filter(m => m.type === "audio" || AUDIO_EXTS.has(m.extension));
    for (const q of AUDIO_PRIO) {
        const f = auds.find(m => m.quality === q || m.extension === q);
        if (f) return f;
    }
    return auds[0] ?? null;
}

export function pickImages(medias) {
    return medias.filter(m => m.type === "image" || IMAGE_EXTS.has(m.extension));
}

export function isAudioSource(source) {
    if (!source) return false;
    const s = source.toLowerCase();
    return AUDIO_SOURCES.some(p => s.includes(p));
}
ensureSession().catch(e => log.warn(`[ORG] Khởi tạo session lỗi: ${e.message}`));
