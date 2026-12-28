import {prismadb} from "@/lib/prisma";
import {actor,body,reply,boundaryError} from "@/lib/brand-boundary";
import {convertFormSubmission} from "@/lib/form-boundary";
import type {DB} from "@/lib/campaign-policy";
export async function POST(req:Request){try{const a=await actor(req),b=await body(req);const lead=await prismadb.$transaction((db:DB)=>convertFormSubmission(db,a,b.submissionId));return reply({success:true,leadId:lead.id,lead,reviewRequired:true});}catch(e){return boundaryError(e);}}
