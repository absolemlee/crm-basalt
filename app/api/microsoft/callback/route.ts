import { NextRequest } from "next/server";
import { completeMailbox } from "@/lib/mailbox-routes";
export const dynamic = "force-dynamic";
export async function GET(req: NextRequest) { return completeMailbox(req, "microsoft"); }
