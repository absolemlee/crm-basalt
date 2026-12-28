import { beginMailbox } from "@/lib/mailbox-routes";
export const dynamic = "force-dynamic";
export async function GET(req: Request) { return beginMailbox(req, "microsoft"); }
