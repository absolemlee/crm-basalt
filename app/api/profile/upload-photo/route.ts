import {uploadPrivate} from "@/lib/private-storage";
export const POST=(req:Request)=>uploadPrivate(req,"AVATAR");
