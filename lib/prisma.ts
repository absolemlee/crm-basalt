import { PrismaClient } from "@prisma/client";

import { scopedPrismaOperation } from "@/lib/prisma-tenant-scope";

const baseClient = new PrismaClient();
const client = baseClient.$extends({
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        return scopedPrismaOperation(model, operation, args, query);
      }
    }
  }
});

const globalForPrisma = globalThis as unknown as { prismadb_v5: any };

export const prismadb = globalForPrisma.prismadb_v5 || client;

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prismadb_v5 = prismadb;
}
