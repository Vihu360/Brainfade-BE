import { createHash } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

import { prisma } from './db.js';
import { HttpError } from './http.js';

/** 64 hex chars = 256 random bits, generated on the phone. */
export const TOKEN_RE = /^[0-9a-f]{64}$/;

export function hashToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

export type AuthedRequest = Request & { userId: string };

/** Resolves `Authorization: Bearer <token>` to a user, or 401. */
export async function requireUser(req: Request, _res: Response, next: NextFunction) {
  const token = /^Bearer (.+)$/.exec(req.header('authorization') ?? '')?.[1];
  if (!token || !TOKEN_RE.test(token)) throw new HttpError(401, 'unauthorized');
  const user = await prisma.user.findUnique({
    where: { tokenHash: hashToken(token) },
    select: { id: true },
  });
  if (!user) throw new HttpError(401, 'unauthorized');
  (req as AuthedRequest).userId = user.id;
  next();
}

export function userIdOf(req: Request) {
  return (req as AuthedRequest).userId;
}
