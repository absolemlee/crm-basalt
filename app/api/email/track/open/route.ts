import { NextResponse } from "next/server";
import { recordVerifiedOpen } from "@/lib/email-engagement";
const PIXEL=Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7","base64");
export async function GET(req:Request){
    await recordVerifiedOpen(new URL(req.url).searchParams.get("token")||"");
    return new NextResponse(PIXEL,{headers:{"Content-Type":"image/gif","Cache-Control":"no-store"}});
}
