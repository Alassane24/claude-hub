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

export function authMiddleware(expected: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    const bearer = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
    const query = typeof req.query.token === "string" ? req.query.token : undefined;
    if (checkToken(bearer, expected) || checkToken(query, expected)) return next();
    res.status(401).json({ error: "unauthorized" });
  };
}
