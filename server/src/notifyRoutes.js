import { Router } from "express";
import { requireAuth } from "./auth.js";
import { HttpError } from "./errors.js";
import { createTelegramLink, registerPushToken, removePushToken, removeTelegramChat, sendTest } from "./notify.js";

export const notifyRouter = Router();
notifyRouter.use(["/notify", "/push"], requireAuth);

// Family alerts (Telegram)
notifyRouter.post("/notify/telegram/link", (req, res) => res.status(201).json(createTelegramLink(req.user.id)));
notifyRouter.delete("/notify/telegram/:id", (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) throw new HttpError(404, "Not found.", "not-found");
  removeTelegramChat(req.user.id, id);
  res.json({ ok: true });
});
notifyRouter.post("/notify/test", async (req, res, next) => {
  try { res.json(await sendTest(req.user.id)); } catch (e) { next(e); }
});

// Phone push (the mobile app registers and removes its token)
notifyRouter.post("/push/register", (req, res) => {
  registerPushToken(req.user.id, req.body?.token, req.body?.platform);
  res.status(201).json({ ok: true });
});
notifyRouter.delete("/push/register", (req, res) => {
  removePushToken(req.user.id, req.body?.token);
  res.json({ ok: true });
});
