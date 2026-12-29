import {keyHandler} from "@/lib/v1-boundary";
import {recordList,recordCreate} from "@/lib/v1-crm-records";
export const GET=(req:Request)=>keyHandler(req,a=>recordList(req,a,"accounts"));
export const POST=(req:Request)=>keyHandler(req,a=>recordCreate(req,a,"accounts"));
