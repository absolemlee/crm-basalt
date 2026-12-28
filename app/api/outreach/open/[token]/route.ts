import { NextResponse } from "next/server";
import { recordVerifiedOpen } from "@/lib/email-engagement";
const PIXEL=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=","base64");
export async function GET(_req:Request,{params}:{params:Promise<{token:string}>}){
    await recordVerifiedOpen((await params).token?.replace(/\.png$/i,"")||"");
    return new NextResponse(PIXEL,{headers:{"Content-Type":"image/png","Cache-Control":"no-store"}});
}
