import { NextResponse } from "next/server";
import { verifyVoiceEvent, handleVoiceEvent, VoiceEventError } from "@/lib/voice-event";
export async function POST(req:Request){
    try { return NextResponse.json(await handleVoiceEvent(await verifyVoiceEvent(req))); }
    catch(e){ return NextResponse.json({message:"Voice event rejected"},{status:e instanceof VoiceEventError?e.status:503}); }
}
