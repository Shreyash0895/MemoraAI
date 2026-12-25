/*
 * Shared monitoring logic. Used by the badge (device.js), the dashboard's
 * demo simulator (dashboard.js) and the scheduler (monitor.js), so every
 * source goes through the same geofence and alert rules.
 */
import { db } from "./db.js";
import { distanceMeters } from "./geo.js";
import { HttpError } from "./errors.js";
import { queueAlertNotification } from "./notify.js";

export const DEFAULT_HOME = { lat: 18.5204, lng: 73.8567 }; // placeholder (Pune); caregivers set their own
const MAX_LOCATIONS = 2000; // history kept per caregiver
const LOW_BATTERY_ON = 20;
const LOW_BATTERY_OFF = 30;

export function logActivity(userId, kind, message, at = Date.now()) {
  const info = db
    .prepare("INSERT INTO activity (user_id, kind, text, created_at) VALUES (?, ?, ?, ?)")
    .run(userId, kind, message, at);
  return { id: Number(info.lastInsertRowid), kind, text: message, at };
}

export function createAlert(userId, { type, severity, title, detail }, at = Date.now()) {
  const info = db
    .prepare("INSERT INTO alerts (user_id, type, severity, title, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(userId, type, severity, title, detail, at);
  const alert = { id: Number(info.lastInsertRowid), type, severity, title, detail, status: "new", at };
  queueAlertNotification(userId, alert); // tells family (Telegram and phone push) if it is serious enough
  return alert;
}

export function getSettings(userId) {
  let s = db.prepare("SELECT * FROM settings WHERE user_id = ?").get(userId);
  if (!s) {
    db.prepare("INSERT OR IGNORE INTO settings (user_id, home_lat, home_lng) VALUES (?, ?, ?)")
      .run(userId, DEFAULT_HOME.lat, DEFAULT_HOME.lng);
    s = db.prepare("SELECT * FROM settings WHERE user_id = ?").get(userId);
  }
  return s;
}

/** Saves a GPS reading and runs the geofence check. Alerts fire once per exit. */
export function processTelemetry(userId, lat, lng) {
  const s = getSettings(userId);
  db.prepare("INSERT INTO locations (user_id, lat, lng, recorded_at) VALUES (?, ?, ?, ?)").run(userId, lat, lng, Date.now());
  db.prepare("DELETE FROM locations WHERE user_id = ? AND id NOT IN (SELECT id FROM locations WHERE user_id = ? ORDER BY id DESC LIMIT ?)")
    .run(userId, userId, MAX_LOCATIONS);

  const dist = distanceMeters(lat, lng, s.home_lat, s.home_lng);
  const comeBackAt = s.radius_m - Math.min(20, s.radius_m * 0.2); // buffer so GPS jitter doesn't flip-flop
  let outside = !!s.outside;

  if (dist > s.radius_m && !outside) {
    outside = true;
    db.prepare("UPDATE settings SET outside = 1 WHERE user_id = ?").run(userId);
    createAlert(userId, { type: "geofence", severity: "high", title: "Left safe zone", detail: `Patient is ${Math.round(dist)} m from home.` });
    logActivity(userId, "warn", "Left the safe zone");
  } else if (dist < comeBackAt && outside) {
    outside = false;
    db.prepare("UPDATE settings SET outside = 0 WHERE user_id = ?").run(userId);
    logActivity(userId, "ok", "Back inside the safe zone");
  }
  return { distance: Math.round(dist), outside };
}

/** Records the badge battery level; one alert per drain, re-armed after recharging. */
export function processBattery(userId, level) {
  db.prepare("UPDATE devices SET battery = ? WHERE user_id = ?").run(level, userId);
  const s = getSettings(userId);
  if (level <= LOW_BATTERY_ON && !s.low_battery) {
    db.prepare("UPDATE settings SET low_battery = 1 WHERE user_id = ?").run(userId);
    createAlert(userId, { type: "battery", severity: "low", title: "Low battery", detail: `Badge battery is at ${level}%.` });
    logActivity(userId, "warn", `Badge battery low (${level}%)`);
  } else if (level >= LOW_BATTERY_OFF && s.low_battery) {
    db.prepare("UPDATE settings SET low_battery = 0 WHERE user_id = ?").run(userId);
  }
}

export function raiseSOS(userId, detail = "The patient pressed the emergency button on the badge.") {
  const alert = createAlert(userId, { type: "sos", severity: "critical", title: "SOS button pressed", detail });
  logActivity(userId, "warn", "SOS button pressed");
  return alert;
}

const FALL_COOLDOWN_MS = 2 * 60 * 1000;

/** Checks the optional position and impact strength sent with a fall report. */
export function parseFall(body) {
  const out = {};
  if (body?.lat !== undefined || body?.lng !== undefined) {
    const lat = Number(body.lat), lng = Number(body.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180)
      throw new HttpError(400, "Invalid coordinates.");
    out.lat = lat; out.lng = lng;
  }
  if (body?.impactG !== undefined) {
    const g = Number(body.impactG);
    if (!Number.isFinite(g) || g < 0 || g > 30) throw new HttpError(400, "impactG must be a number from 0 to 30.");
    out.impactG = g;
  }
  return out;
}

/**
 * A fall was detected (by the badge, or by the patient's phone) and not cancelled by the wearer.
 * Critical alert with the last known location; repeats within 2 minutes are ignored.
 */
export function raiseFall(userId, { lat, lng, impactG, source = "badge" } = {}, now = Date.now()) {
  if (db.prepare("SELECT 1 FROM alerts WHERE user_id = ? AND type = 'fall' AND created_at >= ?").get(userId, now - FALL_COOLDOWN_MS))
    return { repeat: true };
  if (Number.isFinite(lat) && Number.isFinite(lng)) processTelemetry(userId, lat, lng); // saves where it happened
  const strength = Number.isFinite(impactG) ? ` (impact about ${impactG.toFixed(1)} g)` : "";
  const alert = createAlert(userId, {
    type: "fall", severity: "critical", title: "Possible fall detected",
    detail: `A possible fall was detected by the ${source}${strength}. Please check on them now.`,
  }, now);
  logActivity(userId, "warn", "Possible fall detected", now);
  return { repeat: false, alertId: alert.id };
}
