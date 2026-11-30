-- fechamento comercial do mês (contratos assinados até essa data contam no mês)
CREATE TABLE "CommercialClose" (
    "month" TEXT NOT NULL,
    "closesOn" DATE NOT NULL,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CommercialClose_pkey" PRIMARY KEY ("month")
);
