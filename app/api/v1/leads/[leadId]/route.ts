import {keyHandler} from "@/lib/v1-boundary";
import {recordDetail,recordUpdate} from "@/lib/v1-crm-records";
type P={params:Promise<{leadId:string}>};
export async function GET(req:Request,{params}:P){const {leadId}=await params;return keyHandler(req,a=>recordDetail(a,"leads",leadId));}
export async function PUT(req:Request,{params}:P){const {leadId}=await params;return keyHandler(req,a=>recordUpdate(req,a,"leads",leadId));}
export async function DELETE(req:Request,{params}:P){const {leadId}=await params;return keyHandler(req,a=>recordUpdate(req,a,"leads",leadId,true));}
