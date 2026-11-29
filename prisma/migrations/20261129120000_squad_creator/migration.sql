-- The squad's creator can rename it and change its daily goal.

-- AlterTable
ALTER TABLE "Squad" ADD COLUMN "createdById" TEXT;

-- Existing squads: whoever joined first created it.
UPDATE "Squad" s SET "createdById" = (
  SELECT m."userId" FROM "SquadMember" m
  WHERE m."squadId" = s."id"
  ORDER BY m."joinedAt" ASC, m."userId" ASC
  LIMIT 1
);

-- CreateIndex
CREATE INDEX "Squad_createdById_idx" ON "Squad"("createdById");

-- AddForeignKey
ALTER TABLE "Squad" ADD CONSTRAINT "Squad_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
