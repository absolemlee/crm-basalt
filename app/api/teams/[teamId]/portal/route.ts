import {portalList,portalSave} from "@/lib/portal-management";
type Props={params:Promise<{teamId:string}>};
export async function GET(req:Request,{params}:Props){return portalList(req,(await params).teamId,true);}
export async function POST(req:Request,{params}:Props){return portalSave(req,(await params).teamId,true);}
