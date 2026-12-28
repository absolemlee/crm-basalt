import { authOptions } from "@/lib/auth";
import { prismadb } from "@/lib/prisma";
import { getServerSession } from "next-auth";
import { isObjectId } from "@/lib/tenant-policy";

/** Browser-facing profile/certificate/dashboard data. Never serialize credential,
 * MFA or recovery secrets from the Users record. */
export const getUser = async () => {
  const session = await getServerSession(authOptions);
  if (!isObjectId(session?.user?.id)) throw new Error("User not found");
  const data = await prismadb.users.findUnique({
    where: { id: session!.user.id, userStatus: "ACTIVE", session_version: session!.user.session_version },
    select: {
      id: true, name: true, email: true, username: true, account_name: true, avatar: true,
      lastKnownRegion: true, userLanguage: true, mfaEnabled: true, mfaMethod: true,
      university_level: true,
      assigned_team: { select: { id: true, subscription_plan: true, module_overrides: true,
        assigned_plan: { select: { slug: true, features: true } } } },
    },
  });
  if (!data) throw new Error("User not found");
  return data as any;
};
