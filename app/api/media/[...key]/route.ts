import {mediaResponse} from "@/lib/private-storage";
export const dynamic="force-dynamic";
export async function GET(req:Request,{params}:{params:Promise<{key:string[]}>}){
    return mediaResponse(req,(await params).key.join("/"));
}
