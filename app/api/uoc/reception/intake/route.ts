import { NextResponse } from "next/server";
import { receiveMameyal } from "@/lib/reception/mameyal-intake";
export const runtime = "nodejs";
export async function POST(req:Request){
  const response=await receiveMameyal(req);
  return NextResponse.json(response.body,{status:response.status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
}
