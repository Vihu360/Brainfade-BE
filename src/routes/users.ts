import { Router } from 'express';
import { z } from 'zod';

import { hashToken, requireUser, TOKEN_RE, userIdOf } from '../auth.js';
import { prisma } from '../db.js';
import { daySchema, toDayString } from '../http.js';
import { handOverSquads } from './squads.js';

/** POST /users: public, the only unauthenticated write. */
export const users = Router();

const publicUser = { id: true, displayName: true, avatar: true, createdAt: true } as const;

/**
 * Register this phone (idempotent: the same token always maps to the same user).
 * The token never leaves the phone except in this call and the Authorization header.
 *
 * deviceKey (optional, same shape as a token) is derived by the app from Android's per-app
 * device ID, which survives an uninstall. A new token with a known device key is a
 * reinstall on the same phone: the token is swapped in on that account and the response
 * says `recovered: true`, so the app can fetch its past days back.
 */
users.post('/', async (req, res) => {
  const body = z
    .object({
      token: z.string().regex(TOKEN_RE, 'expected 64 hex chars'),
      deviceKey: z.string().regex(TOKEN_RE, 'expected 64 hex chars').optional(),
      displayName: z.string().trim().min(1).max(40).optional(),
    })
    .parse(req.body);
  const tokenHash = hashToken(body.token);
  const deviceKeyHash = body.deviceKey ? hashToken(body.deviceKey) : null;

  const known = await prisma.user.findUnique({
    where: { tokenHash },
    select: { ...publicUser, deviceKeyHash: true },
  });
  if (known) {
    // installed before device keys existed: remember this phone's key from now on
    if (deviceKeyHash && !known.deviceKeyHash) {
      const taken = await prisma.user.findUnique({ where: { deviceKeyHash }, select: { id: true } });
      if (!taken) await prisma.user.update({ where: { id: known.id }, data: { deviceKeyHash } });
    }
    const { deviceKeyHash: _key, ...user } = known;
    res.json({ ...user, recovered: false });
    return;
  }

  if (deviceKeyHash) {
    const previous = await prisma.user.findUnique({ where: { deviceKeyHash }, select: { id: true } });
    if (previous) {
      const user = await prisma.user.update({
        where: { id: previous.id },
        data: { tokenHash }, // the old install's token stops working
        select: publicUser,
      });
      res.json({ ...user, recovered: true });
      return;
    }
  }

  const user = await prisma.user.create({
    data: { tokenHash, deviceKeyHash, displayName: body.displayName },
    select: publicUser,
  });
  res.json({ ...user, recovered: false });
});

/** /me/*: everything about the signed-in user. */
export const me = Router();
me.use(requireUser);

me.get('/', async (req, res) => {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userIdOf(req) },
    select: publicUser,
  });
  res.json(user);
});

/**
 * Delete the account and everything tied to it: daily totals, squad memberships and the
 * device key (so a reinstall starts fresh). Squads left with no members go too. Final.
 */
me.delete('/', async (req, res) => {
  const userId = userIdOf(req);
  await prisma.$transaction(async (tx) => {
    const squadIds = (
      await tx.squadMember.findMany({ where: { userId }, select: { squadId: true } })
    ).map((m) => m.squadId);
    await tx.user.delete({ where: { id: userId } }); // cascades to stats and memberships
    if (squadIds.length) await tx.squad.deleteMany({ where: { id: { in: squadIds }, members: { none: {} } } });
    // squads this account created, still with members: someone else takes over
    await handOverSquads(tx, squadIds);
  });
  res.status(204).end();
});

me.patch('/', async (req, res) => {
  const body = z
    .object({
      displayName: z.string().trim().min(1).max(40).optional(),
      // a preset icon key (the app owns the set, so new icons need no server change);
      // null goes back to the initial
      avatar: z
        .string()
        .regex(/^[a-z0-9-]{1,24}$/)
        .nullable()
        .optional(),
    })
    .refine((b) => b.displayName !== undefined || b.avatar !== undefined, 'nothing_to_update')
    .parse(req.body);
  const user = await prisma.user.update({
    where: { id: userIdOf(req) },
    data: { displayName: body.displayName, avatar: body.avatar },
    select: publicUser,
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
  /** reels per app (Android package name) */
  perApp: z
    .record(z.string().min(1).max(100), z.number().int().min(0))
    .refine((m) => Object.keys(m).length <= 50, 'too many apps')
    .optional(),
  /** reels per local hour, 0..23 */
  hours: z.array(z.number().int().min(0)).length(24).optional(),
});

/**
 * Upsert one local calendar day's totals. The phone always sends the whole day,
 * so repeating a request is harmless. Raw reel timestamps never leave the phone: only
 * counts, including reels per app and per hour.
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
