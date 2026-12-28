import {keyHandler,listOpps,createOpp} from "@/lib/v1-boundary";
export const GET=(req:Request)=>keyHandler(req,a=>listOpps(req,a));
export const POST=(req:Request)=>keyHandler(req,a=>createOpp(req,a));
