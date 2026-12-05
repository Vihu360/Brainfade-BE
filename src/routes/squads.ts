import { randomInt } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';

import { requireUser, userIdOf } from '../auth.js';
import { prisma } from '../db.js';
import { daySchema, HttpError, toDayString } from '../http.js';

export const squads = Router();
squads.use(requireUser);

const MAX_MEMBERS = 5;
// no 0/O/1/I, so codes are easy to read out loud
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function inviteCode() {
  return Array.from({ length: 6 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
}

type Db = Pick<typeof prisma, 'squad' | 'squadMember'>;

/**
 * One squad per person: creating or joining is refused while the user is in a squad (they
 * leave it first). Users who were already in several before this rule keep them.
 */
async function assertNotInSquad(userId: string) {
  const inOne = await prisma.squadMember.findFirst({ where: { userId }, select: { squadId: true } });
  if (inOne) throw new HttpError(409, 'already_in_squad');
}

/**
 * Squads whose creator is [leaving] (or gone, e.g. a deleted account) pass to their
 * longest-standing member, so someone can always rename them and change the goal.
 */
export async function handOverSquads(db: Db, squadIds: string[], leaving?: string) {
  if (squadIds.length === 0) return;
  const orphans = await db.squad.findMany({
    where: {
      id: { in: squadIds },
      OR: [{ createdById: null }, ...(leaving ? [{ createdById: leaving }] : [])],
    },
    select: { id: true },
  });
  for (const { id } of orphans) {
    const next = await db.squadMember.findFirst({
      where: { squadId: id, ...(leaving ? { userId: { not: leaving } } : {}) },
      orderBy: [{ joinedAt: 'asc' }, { userId: 'asc' }],
      select: { userId: true },
    });
    await db.squad.update({ where: { id }, data: { createdById: next?.userId ?? null } });
  }
}

/**
 * Shared brain health for one day: every reel any member watches past the
 * goal damages everyone's brain. 0..100.
 */
export function squadHealth(memberReels: number[], reelGoal: number) {
  const overshoot = memberReels.reduce((sum, r) => sum + Math.max(0, r - reelGoal), 0);
  return Math.max(0, Math.round(100 - (overshoot / reelGoal) * 25));
}

squads.post('/', async (req, res) => {
  const body = z
    .object({
      name: z.string().trim().min(1).max(40),
      reelGoal: z.number().int().min(5).max(1000).optional(),
    })
    .parse(req.body);
  const userId = userIdOf(req);
  await assertNotInSquad(userId);

  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const squad = await prisma.squad.create({
        data: {
          name: body.name,
          reelGoal: body.reelGoal,
          inviteCode: inviteCode(),
          createdById: userId,
          members: { create: { userId } },
        },
      });
      res.status(201).json(squad);
      return;
    } catch (e) {
      // P2002 = unique constraint violation; retry only on an invite-code collision
      if ((e as { code?: string }).code !== 'P2002') throw e;
    }
  }
  throw new HttpError(503, 'could_not_allocate_invite_code');
});

squads.post('/join', async (req, res) => {
  const { inviteCode: code } = z.object({ inviteCode: z.string().trim().length(6) }).parse(req.body);
  const userId = userIdOf(req);

  const squad = await prisma.squad.findUnique({
    where: { inviteCode: code.toUpperCase() },
    include: { _count: { select: { members: true } } },
  });
  if (!squad) throw new HttpError(404, 'squad_not_found');

  const already = await prisma.squadMember.findUnique({
    where: { squadId_userId: { squadId: squad.id, userId } },
  });
  // already in this one: joining again just opens it
  if (!already) {
    await assertNotInSquad(userId);
    if (squad._count.members >= MAX_MEMBERS) throw new HttpError(409, 'squad_full');
    await prisma.squadMember.create({ data: { squadId: squad.id, userId } });
  }
  res.json({ id: squad.id, name: squad.name, inviteCode: squad.inviteCode, reelGoal: squad.reelGoal });
});

/** Squad brain for a day (default today, UTC): each member's numbers plus the shared health. */
squads.get('/:squadId', async (req, res) => {
  const { squadId } = z.object({ squadId: z.uuid() }).parse(req.params);
  const { day } = z.object({ day: daySchema.optional() }).parse(req.query);
  const date = day ?? new Date(`${toDayString(new Date())}T00:00:00.000Z`);

  const squad = await prisma.squad.findUnique({
    where: { id: squadId },
    include: {
      members: {
        include: {
          user: {
            select: { id: true, displayName: true, avatar: true, stats: { where: { day: date }, take: 1 } },
          },
        },
      },
    },
  });
  // 404 (not 403) for non-members, so squad ids can't be probed
  if (!squad || !squad.members.some((m) => m.userId === userIdOf(req))) {
    throw new HttpError(404, 'squad_not_found');
  }

  const me = userIdOf(req);
  const members = squad.members
    .map((m) => {
      const stat = m.user.stats[0];
      const reels = stat?.reels ?? 0;
      return {
        userId: m.user.id,
        displayName: m.user.displayName,
        avatar: m.user.avatar,
        isMe: m.user.id === me,
        reels,
        skimScore: stat?.skimScore ?? 0,
        overGoal: Math.max(0, reels - squad.reelGoal),
        joinedAt: m.joinedAt,
      };
    })
    // leaderboard order: fewest reels first
    .sort((a, b) => a.reels - b.reels || a.joinedAt.getTime() - b.joinedAt.getTime());

  res.json({
    id: squad.id,
    name: squad.name,
    inviteCode: squad.inviteCode,
    reelGoal: squad.reelGoal,
    isCreator: squad.createdById === me,
    day: toDayString(date),
    health: squadHealth(
      members.map((m) => m.reels),
      squad.reelGoal
    ),
    maxMembers: MAX_MEMBERS,
    members,
  });
});

/** Rename the squad or change its daily goal. Only its creator can. */
squads.patch('/:squadId', async (req, res) => {
  const { squadId } = z.object({ squadId: z.uuid() }).parse(req.params);
  const body = z
    .object({
      name: z.string().trim().min(1).max(40).optional(),
      reelGoal: z.number().int().min(5).max(1000).optional(),
    })
    .refine((b) => b.name !== undefined || b.reelGoal !== undefined, 'nothing_to_change')
    .parse(req.body);
  const userId = userIdOf(req);

  const squad = await prisma.squad.findUnique({
    where: { id: squadId },
    select: { createdById: true, members: { where: { userId }, select: { userId: true } } },
  });
  // 404 for non-members, as above
  if (!squad || squad.members.length === 0) throw new HttpError(404, 'squad_not_found');
  if (squad.createdById !== userId) throw new HttpError(403, 'not_squad_creator');

  const updated = await prisma.squad.update({
    where: { id: squadId },
    data: { name: body.name, reelGoal: body.reelGoal },
  });
  res.json({
    id: updated.id,
    name: updated.name,
    inviteCode: updated.inviteCode,
    reelGoal: updated.reelGoal,
  });
});

/** Leave a squad. The last member leaving deletes it (and frees its invite code). */
squads.delete('/:squadId/members/me', async (req, res) => {
  const { squadId } = z.object({ squadId: z.uuid() }).parse(req.params);
  const userId = userIdOf(req);
  const removed = await prisma.squadMember.deleteMany({ where: { squadId, userId } });
  if (removed.count === 0) throw new HttpError(404, 'squad_not_found');
  const left = await prisma.squadMember.count({ where: { squadId } });
  if (left === 0) await prisma.squad.delete({ where: { id: squadId } });
  else await handOverSquads(prisma, [squadId], userId);
  res.json({ ok: true, deletedSquad: left === 0 });
});

/**
 * Remove someone else from the squad. Only its creator can; leaving yourself is the route
 * above. They can come back with the invite code, like anyone.
 */
squads.delete('/:squadId/members/:userId', async (req, res) => {
  const { squadId, userId: target } = z
    .object({ squadId: z.uuid(), userId: z.uuid() })
    .parse(req.params);
  const me = userIdOf(req);

  const squad = await prisma.squad.findUnique({
    where: { id: squadId },
    select: { createdById: true, members: { where: { userId: me }, select: { userId: true } } },
  });
  // 404 for non-members, as above
  if (!squad || squad.members.length === 0) throw new HttpError(404, 'squad_not_found');
  if (squad.createdById !== me) throw new HttpError(403, 'not_squad_creator');
  if (target === me) throw new HttpError(400, 'use_leave_to_remove_yourself');

  const removed = await prisma.squadMember.deleteMany({ where: { squadId, userId: target } });
  if (removed.count === 0) throw new HttpError(404, 'member_not_found');
  res.json({ ok: true });
});
