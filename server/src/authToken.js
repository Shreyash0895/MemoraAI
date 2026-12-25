/* Where a request carries its login token: an "Authorization: Bearer ..." header (the mobile app) or the cookie (the website). */
export const COOKIE = "memora_session";

export function tokenFrom(req) {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers?.authorization ?? "");
  return m ? m[1] : req.cookies?.[COOKIE];
}
