import {leadPreview} from "@/lib/outreach/preview-policy";
export async function POST(req:Request,{params}:{params:Promise<{leadId:string}>}){
    return leadPreview(req,(await params).leadId,"email");
}
