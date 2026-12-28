import {uploadPrivate} from "@/lib/private-storage";
export async function POST(req:Request,{params}:{params:Promise<{projectId:string}>}){
    return uploadPrivate(req,"DOCUMENT",(await params).projectId);
}
