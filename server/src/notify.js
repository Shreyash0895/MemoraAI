/*
 * Tells family when something serious happens, even if the dashboard is closed.
 * Two channels: Telegram (a bot that family members connect to with a link) and
 * phone push notifications (Expo push, for the mobile app).
 * It never blocks or breaks the alert itself: failures are logged and ignored.
 * (No Express in this file, so the rest of the server can use it freely.)
 */
import crypto from "node:crypto";
import { db } from "./db.js";
import { HttpError } from "./errors.js";

export const SEVERITY_ORDER = { low: 0, medium: 1, high: 2, critical: 3 };
const LINK_TTL_MS = 10 * 60 * 1000;
const MAX_CHATS = 5;
const MAX_PUSH_TOKENS = 10;
const TEST_COOLDOWN_MS = 30 * 1000;
const PUSH_TOKEN_RE = /^(Exponent|Expo)PushToken\[[^\]\s]{10,200}\]$/;

// Only alerts at or above this severity are sent (default: high, so SOS, falls and leaving the safe zone)
const minSeverity = () => SEVERITY_ORDER[process.env.NOTIFY_MIN_SEVERITY] ?? SEVERITY_ORDER.high;

const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const botToken = () => process.env.TELEGRAM_BOT_TOKEN || "";
const botName = () => (process.env.TELEGRAM_BOT_USERNAME || "").replace(/^@/, "");
export const telegramConfigured = () => !!botToken() && !!botName();

// The network call can be swapped in tests
let fetchImpl = (...args) => fetch(...args);
export const _setFetch = (f) => { fetchImpl = f; };
const lastTest = new Map();
export const _resetNotifyState = () => lastTest.clear();

// ---------- Telegram ----------
async function tg(method, body) {
  const res = await fetchImpl(`https://api.telegram.org/bot${botToken()}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(method === "getUpdates" ? 40000 : 10000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) {
    const err = new Error(`Telegram ${method} failed: ${data?.description ?? res.status}`);
    err.blocked = res.status === 403; // the person blocked the bot or left the chat
    throw err;
  }
  return data.result;
}

// ---------- the message ----------
const ago = (ms) => {
  const m = Math.round(ms / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};

export function alertText(userId, alert, now = Date.now()) {
  const user = db.prepare("SELECT patient_name FROM users WHERE id = ?").get(userId);
  const tz = db.prepare("SELECT timezone FROM settings WHERE user_id = ?").get(userId)?.timezone || "UTC";
  const loc = db.prepare("SELECT lat, lng, recorded_at AS at FROM locations WHERE user_id = ? ORDER BY id DESC LIMIT 1").get(userId);

  const lines = [`${alert.severity === "critical" ? "🚨" : "⚠️"} ${alert.title}`, `Patient: ${user?.patient_name ?? "unknown"}`, alert.detail];
  if (loc && now - loc.at < 24 * 3600 * 1000) lines.push(`Last location (${ago(now - loc.at)}): https://www.google.com/maps?q=${loc.lat},${loc.lng}`);
  let time;
  try { time = new Date(now).toLocaleTimeString("en-IN", { timeZone: tz, hour: "numeric", minute: "2-digit" }); }
  catch { time = new Date(now).toISOString(); }
  lines.push(`MemoraAI · ${time}`);
  return lines.join("\n");
}

// ---------- sending ----------
async function sendTelegram(userId, text) {
  if (!telegramConfigured()) return 0;
  const chats = db.prepare("SELECT id, chat_id FROM telegram_chats WHERE user_id = ?").all(userId);
  let sent = 0;
  await Promise.all(chats.map(async (c) => {
    try {
      await tg("sendMessage", { chat_id: c.chat_id, text });
      sent++;
    } catch (e) {
      if (e.blocked) db.prepare("DELETE FROM telegram_chats WHERE id = ?").run(c.id); // they left: stop trying
      else console.error("Telegram send failed:", e.message);
    }
  }));
  return sent;
}

async function sendPush(userId, { title, body, data }) {
  const tokens = db.prepare("SELECT token FROM push_tokens WHERE user_id = ?").all(userId).map((r) => r.token);
  if (!tokens.length) return 0;
  const messages = tokens.map((to) => ({ to, title, body, data, sound: "default", priority: "high", channelId: "alerts" }));
  const res = await fetchImpl("https://exp.host/--/api/v2/push/send", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(messages),
    signal: AbortSignal.timeout(10000),
  });
  const out = await res.json().catch(() => null);
  const tickets = Array.isArray(out?.data) ? out.data : [];
  let sent = 0;
  tickets.forEach((t, i) => {
    if (t?.status === "ok") sent++;
    else if (t?.details?.error === "DeviceNotRegistered") db.prepare("DELETE FROM push_tokens WHERE token = ?").run(tokens[i]);
  });
  return sent;
}

/** Sends one alert to everyone connected, if it is serious enough. */
export async function notifyAlert(userId, alert, now = Date.now()) {
  if ((SEVERITY_ORDER[alert.severity] ?? 0) < minSeverity()) return { telegram: 0, push: 0, skipped: true };
  const [t, p] = await Promise.allSettled([
    sendTelegram(userId, alertText(userId, alert, now)),
    sendPush(userId, { title: alert.title, body: alert.detail, data: { alertId: alert.id, type: alert.type } }),
  ]);
  for (const r of [t, p]) if (r.status === "rejected") console.error("Notification failed:", r.reason?.message);
  return { telegram: t.status === "fulfilled" ? t.value : 0, push: p.status === "fulfilled" ? p.value : 0, skipped: false };
}

/** Fire and forget: called whenever an alert is created. Can never break the alert. */
export function queueAlertNotification(userId, alert) {
  try { notifyAlert(userId, alert).catch((e) => console.error("Notification failed:", e.message)); }
  catch (e) { console.error("Notification failed:", e.message); }
}

// ---------- connecting a family member's Telegram ----------
export function createTelegramLink(userId, now = Date.now()) {
  if (!telegramConfigured())
    throw new HttpError(503, "Family alerts aren’t set up on this server yet. See “Family alerts” in the README.", "telegram-not-configured");
  db.prepare("DELETE FROM telegram_links WHERE expires_at < ?").run(now);
  db.prepare("DELETE FROM telegram_links WHERE user_id = ?").run(userId);
  const code = crypto.randomBytes(6).toString("base64url"); // 8 URL-safe characters
  db.prepare("INSERT INTO telegram_links (user_id, code_hash, expires_at) VALUES (?, ?, ?)").run(userId, sha(code), now + LINK_TTL_MS);
  return { code, link: `https://t.me/${botName()}?start=${code}`, expiresAt: now + LINK_TTL_MS };
}

export function removeTelegramChat(userId, id) {
  const info = Number.isInteger(id) ? db.prepare("DELETE FROM telegram_chats WHERE id = ? AND user_id = ?").run(id, userId) : { changes: 0 };
  if (!info.changes) throw new HttpError(404, "Not found.", "not-found");
}

export function notifySummary(userId) {
  return {
    telegram: {
      configured: telegramConfigured(),
      botUsername: botName(),
      chats: db.prepare("SELECT id, name, created_at AS createdAt FROM telegram_chats WHERE user_id = ? ORDER BY id").all(userId),
    },
    pushDevices: db.prepare("SELECT COUNT(*) AS c FROM push_tokens WHERE user_id = ?").get(userId).c,
  };
}

/** Handles one message sent to the bot: "/start <code>" connects, "/stop" disconnects. */
export async function handleTelegramUpdate(update, now = Date.now()) {
  const msg = update?.message;
  if (!msg?.text || !msg.chat) return;
  const chatId = String(msg.chat.id);
  const text = msg.text.trim();
  const reply = (t) => tg("sendMessage", { chat_id: chatId, text: t }).catch((e) => console.error("Telegram reply failed:", e.message));

  const start = /^\/start(?:@\w+)?(?:\s+(\S+))?$/.exec(text);
  if (start) {
    const code = start[1];
    if (!code) return reply("Hi! To get MemoraAI alerts, open the link from the caregiver’s dashboard (Settings, Family alerts).");
    const row = db.prepare("SELECT user_id FROM telegram_links WHERE code_hash = ? AND expires_at > ?").get(sha(code), now);
    if (!row) return reply("That link has expired or was already used. Please ask for a new one.");

    const already = db.prepare("SELECT 1 FROM telegram_chats WHERE user_id = ? AND chat_id = ?").get(row.user_id, chatId);
    if (!already && db.prepare("SELECT COUNT(*) AS c FROM telegram_chats WHERE user_id = ?").get(row.user_id).c >= MAX_CHATS)
      return reply("Too many people are already connected. Ask the caregiver to remove someone first.");

    const name = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(" ") || msg.chat.title || "Family member";
    db.prepare("INSERT OR IGNORE INTO telegram_chats (user_id, chat_id, name, created_at) VALUES (?, ?, ?, ?)").run(row.user_id, chatId, name.slice(0, 80), now);
    db.prepare("DELETE FROM telegram_links WHERE user_id = ?").run(row.user_id); // a link works once
    const patient = db.prepare("SELECT patient_name FROM users WHERE id = ?").get(row.user_id)?.patient_name ?? "the patient";
    return reply(`✅ Connected. You’ll get alerts about ${patient} here: SOS, falls and leaving the safe zone. Send /stop to stop.`);
  }

  if (/^\/stop(?:@\w+)?$/.test(text)) {
    const removed = db.prepare("DELETE FROM telegram_chats WHERE chat_id = ?").run(chatId).changes;
    return reply(removed ? "Stopped. You won’t get alerts here any more." : "You weren’t connected.");
  }
}

let polling = false;
/** Listens for messages to the bot. Uses long polling, so no public web address is needed. */
export function startTelegramPolling() {
  if (!telegramConfigured() || polling) return;
  polling = true;
  let offset = 0;
  let wait = 2000;
  (async function loop() {
    for (;;) {
      try {
        const updates = await tg("getUpdates", { offset, timeout: 25, allowed_updates: ["message"] });
        wait = 2000;
        for (const u of updates) {
          offset = u.update_id + 1;
          await handleTelegramUpdate(u).catch((e) => console.error("Telegram update failed:", e.message));
        }
      } catch (e) {
        console.error("Telegram polling:", e.message);
        await new Promise((r) => setTimeout(r, wait));
        wait = Math.min(wait * 2, 60000);
      }
    }
  })();
  console.log(`Family alerts via Telegram are on (bot @${botName()})`);
}

// ---------- phone push (the mobile app registers its token) ----------
export function registerPushToken(userId, token, platform) {
  const t = String(token ?? "");
  if (!PUSH_TOKEN_RE.test(t)) throw new HttpError(400, "That doesn’t look like a push token.");
  if (!["ios", "android"].includes(platform)) throw new HttpError(400, "Platform must be ios or android.");
  const others = db.prepare("SELECT COUNT(*) AS c FROM push_tokens WHERE user_id = ? AND token != ?").get(userId, t).c;
  if (others >= MAX_PUSH_TOKENS) throw new HttpError(400, `You can register up to ${MAX_PUSH_TOKENS} phones.`);
  db.prepare(`INSERT INTO push_tokens (user_id, token, platform, created_at) VALUES (?, ?, ?, ?)
              ON CONFLICT(token) DO UPDATE SET user_id = excluded.user_id, platform = excluded.platform`)
    .run(userId, t, platform, Date.now());
}

export function removePushToken(userId, token) {
  db.prepare("DELETE FROM push_tokens WHERE user_id = ? AND token = ?").run(userId, String(token ?? ""));
}

/** "Send a test alert" button: checks that family alerts really arrive. */
export async function sendTest(userId, now = Date.now()) {
  if (now - (lastTest.get(userId) ?? 0) < TEST_COOLDOWN_MS) throw new HttpError(429, "Please wait a few seconds before sending another test.", "rate-limited");
  lastTest.set(userId, now);
  const patient = db.prepare("SELECT patient_name FROM users WHERE id = ?").get(userId)?.patient_name ?? "the patient";
  const telegram = await sendTelegram(userId, `✅ Test alert from MemoraAI for ${patient}. If you can read this, family alerts are working.`);
  const push = await sendPush(userId, { title: "MemoraAI test", body: "Family alerts are working.", data: { type: "test" } });
  return { telegram, push };
}
