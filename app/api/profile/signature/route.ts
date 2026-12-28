import {profileRead,profileWrite} from "@/lib/brand-boundary";
export const GET=(req:Request)=>profileRead(req,"signature");
export const POST=(req:Request)=>profileWrite(req,"signature");
