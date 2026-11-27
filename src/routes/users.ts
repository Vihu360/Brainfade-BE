import { Router } from 'express';
import { z } from 'zod';

import { hashToken, requireUser, TOKEN_RE, userIdOf } from '../auth.js';
import { prisma } from '../db.js';
import { daySchema, toDayString } from '../http.js';

/** POST /users: public, the only unauthenticated write. */
export const users = Router();

/**
 * Register this phone (idempotent: the same token always maps to the same user).
 * The token never leaves the phone except in this call and the Authorization header.
 */
users.post('/', async (req, res) => {
  const body = z
    .object({
      token: z.string().regex(TOKEN_RE, 'expected 64 hex chars'),
      displayName: z.string().trim().min(1).max(40).optional(),
    })
    .parse(req.body);
  const user = await prisma.user.upsert({
    where: { tokenHash: hashToken(body.token) },
    create: { tokenHash: hashToken(body.token), displayName: body.displayName },
    update: {},
    select: { id: true, displayName: true, createdAt: true },
  });
  res.json(user);
});

/** /me/*: everything about the signed-in user. */
export const me = Router();
me.use(requireUser);

me.get('/', async (req, res) => {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userIdOf(req) },
    select: { id: true, displayName: true, createdAt: true },
  });
  res.json(user);
});

me.patch('/', async (req, res) => {
  const { displayName } = z
    .object({ displayName: z.string().trim().min(1).max(40) })
    .parse(req.body);
  const user = await prisma.user.update({
    where: { id: userIdOf(req) },
    data: { displayName },
    select: { id: true, displayName: true, createdAt: true },
  });
  res.json(user);
});

const statsBody = z.object({
  reels: z.number().int().min(0),
  skips: z.number().int().min(0),
  skims: z.number().int().min(0),
  watches: z.number().int().min(0),
  totalMs: z.number().int().min(0),
  skimScore: z.number().int().min(0).max(100),
});

/**
 * Upsert one local calendar day's totals. The phone always sends the whole day,
 * so repeating a request is harmless. Raw reel timestamps never leave the phone.
 */
me.put('/stats/:day', async (req, res) => {
  const { day } = z.object({ day: daySchema }).parse(req.params);
  const data = statsBody.parse(req.body);
  const userId = userIdOf(req);
  const stat = await prisma.dailyStat.upsert({
    where: { userId_day: { userId, day } },
    create: { userId, day, ...data },
    update: data,
  });
  res.json({ ...stat, day: toDayString(stat.day) });
});

me.get('/stats', async (req, res) => {
  const { from, to } = z.object({ from: daySchema, to: daySchema }).parse(req.query);
  const rows = await prisma.dailyStat.findMany({
    where: { userId: userIdOf(req), day: { gte: from, lte: to } },
    orderBy: { day: 'asc' },
  });
  res.json(rows.map((r) => ({ ...r, day: toDayString(r.day) })));
});

me.get('/squads', async (req, res) => {
  const rows = await prisma.squadMember.findMany({
    where: { userId: userIdOf(req) },
    include: { squad: { select: { id: true, name: true, inviteCode: true, reelGoal: true } } },
    orderBy: { joinedAt: 'asc' },
  });
  res.json(rows.map((r) => r.squad));
});
