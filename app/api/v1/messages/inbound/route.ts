import {keyHandler,recordMessage} from "@/lib/v1-boundary";
export const POST=(req:Request)=>keyHandler(req,a=>recordMessage(req,a,true));
