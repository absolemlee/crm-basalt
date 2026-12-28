import { NextResponse } from "next/server";
import { getCurrentUserTeamId } from "@/lib/team-utils";
import { agentCommand, runAgentCommand } from "@/lib/agents/uoc-runtime";

export const runtime="nodejs";
export async function POST(req:Request) {
  const actor=await getCurrentUserTeamId();
  if(!actor)return NextResponse.json({error:"Unauthorized"},{status:401});
  // Never derive authority from a request body or impersonation context.
  if(!actor.teamId||actor.isImpersonating||actor.teamRole==="VIEWER")return NextResponse.json({error:"Denied"},{status:403});
  if(req.headers.get("content-type")?.split(";")[0]!=="application/json")return NextResponse.json({error:"JSON required"},{status:415});
  // NextAuth cookie sessions: reject cross-origin browser submissions.
  const origin=req.headers.get("origin");
  if(origin && origin!==new URL(req.url).origin)return NextResponse.json({error:"Denied"},{status:403});
  let raw:unknown;
  try {
    const reader=req.body?.getReader(); if(!reader)throw Error("Missing body");
    const buffers:Uint8Array[]=[];let size=0;
    while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>8192){await reader.cancel();return NextResponse.json({error:"Too large"},{status:413});}buffers.push(part.value);}
    raw=JSON.parse(Buffer.concat(buffers).toString("utf8"));
  } catch {return NextResponse.json({error:"Invalid JSON"},{status:400});}
  const parsed=agentCommand.safeParse(raw);
  if(!parsed.success)return NextResponse.json({error:"Invalid command"},{status:400});
  const result=await runAgentCommand({userId:actor.userId,teamId:actor.teamId},parsed.data);
  return NextResponse.json(result.body,{status:result.status,headers:{"Cache-Control":"no-store"}});
}
