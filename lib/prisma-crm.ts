import { PrismaClient } from "@prisma/client";
import { scopedPrismaOperation } from "@/lib/prisma-tenant-scope";

function computeCrmUrl(): string {
  const explicit = process.env.CRM_DATABASE_URL;
  if (explicit) return explicit;

  const base = process.env.DATABASE_URL;
  if (!base) {
    throw new Error("Missing DATABASE_URL (or CRM_DATABASE_URL) for CRM Prisma client");
  }

  const dbName = process.env.PRISMA_DB_NAME || "BasaltCRM";
  try {
    const u = new URL(base);
    if (!u.pathname || u.pathname === "/") {
      u.pathname = `/${dbName}`;
    }
    return u.toString();
  } catch (_e) {
    if (base.includes("/")) return base;
    return `${base}/${dbName}`;
  }
}

const crmUrl = computeCrmUrl();

const client = new PrismaClient({
    datasources: { db: { url: crmUrl } },
}).$extends({
    query: {
        $allModels: {
            async $allOperations({ model, operation, args, query }) {
                return scopedPrismaOperation(model, operation, args, query);
            }
        }
    }
});

declare global {
  var cachedPrismaCrm: any | undefined;
}

if (!global.cachedPrismaCrm) {
  global.cachedPrismaCrm = client;
}

export const prismadbCrm = global.cachedPrismaCrm;
