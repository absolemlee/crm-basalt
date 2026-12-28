import {keyHandler,singleMessage} from "@/lib/v1-boundary";
export async function GET(req:Request,{params}:{params:Promise<{messageId:string}>}){const {messageId}=await params;return keyHandler(req,a=>singleMessage(a,messageId));}
