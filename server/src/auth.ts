import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";

export function checkToken(provided: string | undefined, expected: string): boolean {
  // Never throw: a non-string expected (e.g. cfg.token undefined from a damaged
  // config) would make Buffer.from() throw, and on the WS 'upgrade' path that
  // throw escapes as an uncaughtException and crashes the hub. Fail closed.
  if (typeof provided !== "string" || typeof expected !== "string") return false;
  if (!provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/** Bearer-token middleware. `allowQuery` (default false) additionally accepts
 *  `?token=`; REST routes leave it off (a token in a URL leaks via logs/referrer)
 *  and only the WS upgrade — which can't set headers from a browser — reads the
 *  query token directly via checkToken(). */
export function authMiddleware(expected: string, opts: { allowQuery?: boolean } = {}) {
  return (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    const bearer = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
    if (checkToken(bearer, expected)) return next();
    if (opts.allowQuery) {
      const query = typeof req.query.token === "string" ? req.query.token : undefined;
      if (checkToken(query, expected)) return next();
    }
    res.status(401).json({ error: "unauthorized" });
  };
}
