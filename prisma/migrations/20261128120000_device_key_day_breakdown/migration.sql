-- Recover an account after reinstalling on the same phone (device key), and keep
-- per-app and per-hour reel counts with each day's totals.

-- AlterTable
ALTER TABLE "User" ADD COLUMN "deviceKeyHash" TEXT;

-- AlterTable
ALTER TABLE "DailyStat" ADD COLUMN "perApp" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN "hours" INTEGER[] DEFAULT ARRAY[]::INTEGER[];

-- CreateIndex
CREATE UNIQUE INDEX "User_deviceKeyHash_key" ON "User"("deviceKeyHash");
