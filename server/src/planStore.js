/*
 * The patient's daily plan (meals, walks, visits, appointments) and the caregiver's message for today.
 * The plan is shown on the patient screen in time order, and the badge can read it out.
 */
import { db } from "./db.js";
import { HttpError } from "./errors.js";
import { getSettings } from "./core.js";
import { localClock } from "./time.js";

export const KINDS = ["meal", "activity", "visit", "appointment", "other"];
const MAX_ROUTINES = 40;
const MESSAGE_TTL_MS = 18 * 60 * 60 * 1000; // a message for "today" fades away by itself
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const required = (v, max) => {
  const s = String(v ?? "").trim();
  return s && s.length <= max ? s : null;
};
const validDate = (d) => DATE_RE.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
const dayNumber = (d) => Date.parse(`${d}T00:00:00Z`) / 86400000;

export function listRoutines(userId) {
  return db
    .prepare(`SELECT id, title, time, kind, repeats, date, note FROM routines WHERE user_id = ?
              ORDER BY CASE WHEN repeats = 'daily' THEN 0 ELSE 1 END, date, time, id`)
    .all(userId);
}

export function createRoutine(userId, input, now = Date.now()) {
  const title = required(input?.title, 80);
  const time = String(input?.time ?? "");
  const kind = String(input?.kind ?? "other");
  const repeats = String(input?.repeats ?? "daily");
  const note = String(input?.note ?? "").trim();
  if (!title) throw new HttpError(400, "Enter what is planned, like “Lunch” or “Doctor visit”.");
  if (!TIME_RE.test(time)) throw new HttpError(400, "Choose a valid time.");
  if (!KINDS.includes(kind)) throw new HttpError(400, "Choose a type.");
  if (!["daily", "once"].includes(repeats)) throw new HttpError(400, "Choose how often.");
  if (note.length > 120) throw new HttpError(400, "Keep the note under 120 characters.");

  let date = null;
  if (repeats === "once") {
    date = String(input?.date ?? "");
    if (!validDate(date)) throw new HttpError(400, "Choose a date.");
    const today = localClock(getSettings(userId).timezone, now).day;
    if (date < today) throw new HttpError(400, "Choose today or a later date.");
  }
  if (db.prepare("SELECT COUNT(*) AS c FROM routines WHERE user_id = ?").get(userId).c >= MAX_ROUTINES)
    throw new HttpError(400, `You can plan up to ${MAX_ROUTINES} things.`);

  const info = db
    .prepare("INSERT INTO routines (user_id, title, time, kind, repeats, date, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(userId, title, time, kind, repeats, date, note, now);
  return { id: Number(info.lastInsertRowid), title, time, kind, repeats, date, note };
}

export function deleteRoutine(userId, id) {
  const info = Number.isInteger(id) ? db.prepare("DELETE FROM routines WHERE id = ? AND user_id = ?").run(id, userId) : { changes: 0 };
  if (!info.changes) throw new HttpError(404, "Not found.", "not-found");
}

/**
 * Today's plan for the patient screen, in time order, each with a gentle status:
 *   earlier (more than an hour ago) | now (from 15 min before to 60 min after) | next | later
 * plus one-off things coming up in the next 7 days.
 */
export function planForToday(userId, now = Date.now()) {
  const clock = localClock(getSettings(userId).timezone, now);
  const rows = db.prepare("SELECT id, title, time, kind, repeats, date, note FROM routines WHERE user_id = ?").all(userId);

  const items = rows
    .filter((r) => r.repeats === "daily" || r.date === clock.day)
    .map((r) => {
      const [h, m] = r.time.split(":").map(Number);
      const sinceStart = clock.minutes - (h * 60 + m);
      const status = sinceStart > 60 ? "earlier" : sinceStart >= -15 ? "now" : "later";
      return { id: r.id, title: r.title, time: r.time, kind: r.kind, note: r.note, status };
    })
    .sort((a, b) => a.time.localeCompare(b.time) || a.id - b.id);
  const next = items.find((i) => i.status === "later");
  if (next) next.status = "next";

  const upcoming = rows
    .filter((r) => r.repeats === "once" && r.date > clock.day)
    .map((r) => ({ id: r.id, title: r.title, time: r.time, kind: r.kind, date: r.date, daysAhead: dayNumber(r.date) - dayNumber(clock.day) }))
    .filter((r) => r.daysAhead <= 7)
    .sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time))
    .slice(0, 5);

  return { items, upcoming };
}

// ---- the caregiver's message for today ----
export function getDailyMessage(userId, now = Date.now()) {
  const s = getSettings(userId);
  return s.daily_message && now - s.daily_message_at < MESSAGE_TTL_MS ? s.daily_message : "";
}

export function getDailyMessageInfo(userId, now = Date.now()) {
  const s = getSettings(userId);
  const active = !!s.daily_message && now - s.daily_message_at < MESSAGE_TTL_MS;
  return { text: s.daily_message, at: s.daily_message_at, active };
}

export function setDailyMessage(userId, message, now = Date.now()) {
  const text = String(message ?? "").trim();
  if (text.length > 160) throw new HttpError(400, "Keep the message under 160 characters.");
  getSettings(userId);
  db.prepare("UPDATE settings SET daily_message = ?, daily_message_at = ? WHERE user_id = ?").run(text, text ? now : 0, userId);
}
