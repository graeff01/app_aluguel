-- CreateTable
CREATE TABLE "VacationPeriod" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE NOT NULL,
    "deadlineOn" DATE NOT NULL,
    "days" INTEGER NOT NULL DEFAULT 30,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VacationPeriod_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VacationLeave" (
    "id" TEXT NOT NULL,
    "periodId" TEXT NOT NULL,
    "startsOn" DATE NOT NULL,
    "endsOn" DATE NOT NULL,
    "days" INTEGER NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VacationLeave_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "VacationPeriod_userId_startsOn_idx" ON "VacationPeriod"("userId", "startsOn");

-- CreateIndex
CREATE INDEX "VacationLeave_periodId_idx" ON "VacationLeave"("periodId");

-- CreateIndex
CREATE INDEX "VacationLeave_startsOn_endsOn_idx" ON "VacationLeave"("startsOn", "endsOn");

-- AddForeignKey
ALTER TABLE "VacationPeriod" ADD CONSTRAINT "VacationPeriod_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VacationLeave" ADD CONSTRAINT "VacationLeave_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "VacationPeriod"("id") ON DELETE CASCADE ON UPDATE CASCADE;

