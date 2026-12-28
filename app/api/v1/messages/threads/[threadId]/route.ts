import {keyHandler,messageThread} from "@/lib/v1-boundary";
export async function GET(req:Request,{params}:{params:Promise<{threadId:string}>}){const {threadId}=await params;return keyHandler(req,a=>messageThread(a,threadId));}
