import {prismadb} from "@/lib/prisma";
import {apiSuccess} from "@/lib/api-response";
import {keyHandler,opportunity,oppView,updateOpp,confirmKey} from "@/lib/v1-boundary";
type P={params:Promise<{opportunityId:string}>};
export async function GET(req:Request,{params}:P){const {opportunityId}=await params;return keyHandler(req,async a=>{const o=await oppView(prismadb,a,await opportunity(prismadb,a,opportunityId));await confirmKey(prismadb,a);return apiSuccess(o);});}
export async function PUT(req:Request,{params}:P){const {opportunityId}=await params;return keyHandler(req,a=>updateOpp(req,a,opportunityId));}
