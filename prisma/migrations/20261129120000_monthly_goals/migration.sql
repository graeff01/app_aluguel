-- metas mensais da locação e o realizado de cada fechamento
CREATE TABLE "MonthlyGoal" (
    "id" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "targetCents" INTEGER NOT NULL,
    "consultants" INTEGER,
    "unitsTarget" INTEGER,
    "actualCents" INTEGER,
    "unitsActual" INTEGER,
    "note" TEXT,
    "closedAt" TIMESTAMP(3),
    "closedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MonthlyGoal_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "MonthlyGoal_year_month_key" ON "MonthlyGoal"("year", "month");
