import {fileLink} from "@/lib/private-storage";
export const GET=(req:Request)=>fileLink(req,true);
