import {portalRegenerate} from "@/lib/portal-management";
export async function POST(req:Request,{params}:{params:Promise<{teamId:string}>}){return portalRegenerate(req,(await params).teamId);}
