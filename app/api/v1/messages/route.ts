import {keyHandler,listMessages,recordMessage} from "@/lib/v1-boundary";
export const GET=(req:Request)=>keyHandler(req,a=>listMessages(req,a));
export const POST=(req:Request)=>keyHandler(req,a=>recordMessage(req,a,false));
