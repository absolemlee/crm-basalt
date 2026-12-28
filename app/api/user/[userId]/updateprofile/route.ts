import { NextResponse } from "next/server";
import { prismadb } from "@/lib/prisma";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { requireAccount, accountHandler, accountDeny, updateAccount } from "@/lib/account-access";
import { systemLogger } from "@/lib/logger";

export async function PUT(req: Request, props: { params: Promise<{ userId: string }> }) {
  return accountHandler(async () => {
    const params = await props.params;
    const { target } = await requireAccount(params.userId, "self");
    const body = await req.json();
    const data: Record<string, string | null> = {};
    for (const field of ["name", "username", "account_name", "lastKnownRegion"]) {
      if (body[field] !== undefined) {
        if (body[field] !== null && (typeof body[field] !== "string" || body[field].length > 200)) accountDeny(400, "Invalid profile field");
        data[field] = body[field];
      }
    }
    const newUserPass = await updateAccount(target, data);
    import("@/actions/quests/add-raw-xp")
      .then((m) => m.grantOneTimeXP({
          userId: params.userId,
          xpAmount: 10,
          flagKey: "profile_completed",
          reason: "Completed User Profile"
      }))
      .catch((e) => systemLogger.warn(`[UPDATE_PROFILE] Failed to award XP: ${e?.message}`));

    import("@/actions/university/log-user-metric")
      .then((m) => m.logUserMetric("updated_timezone"))
      .catch((e) => systemLogger.warn(`[UPDATE_PROFILE] Failed to log user metric: ${e?.message}`));

    return NextResponse.json(newUserPass);
  });
}
