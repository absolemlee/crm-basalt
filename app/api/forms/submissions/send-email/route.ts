import {prismadb} from "@/lib/prisma";
import {actor,body,reply,boundaryError} from "@/lib/brand-boundary";
import {managedSubmission} from "@/lib/form-boundary";
import {problem} from "@/lib/campaign-policy";
export async function POST(req:Request){try{const a=await actor(req),b=await body(req);await managedSubmission(prismadb,a,b.submissionId,true);return problem(409,"Form notification requires verified recipient and transport");}catch(e){return boundaryError(e);}}
