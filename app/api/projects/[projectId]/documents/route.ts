import {NextResponse} from "next/server";
import {browserCampaignActor,campaignBody,campaignError,problem} from "@/lib/campaign-policy";
import {documentView,projectDocuments} from "@/lib/document-policy";
import {linkProjectDocument} from "@/lib/project-document-policy";
import {isObjectId} from "@/lib/tenant-policy";
export async function GET(req:Request,{params}:{params:Promise<{projectId:string}>}){
    try{return NextResponse.json({documents:await projectDocuments(await browserCampaignActor(req,false),(await params).projectId)},{headers:{"Cache-Control":"private, no-store"}});}
    catch(e){return campaignError(e);}
}
export async function POST(req:Request,{params}:{params:Promise<{projectId:string}>}){
    try{
        const actor=await browserCampaignActor(req),b=await campaignBody(req);
        if(!isObjectId(b.documentId))return problem(400,"Invalid document");
        const {doc,link}=await linkProjectDocument(actor,(await params).projectId,b.documentId);
        return NextResponse.json({ok:true,document:await documentView(actor,doc,[link.taskId])},{headers:{"Cache-Control":"private, no-store"}});
    }catch(e){return campaignError(e);}
}
