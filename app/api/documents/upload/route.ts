import {uploadPrivate} from "@/lib/private-storage";
export const maxDuration=30;
export const POST=(req:Request)=>uploadPrivate(req,"DOCUMENT");
