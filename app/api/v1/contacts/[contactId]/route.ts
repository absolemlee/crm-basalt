import {keyHandler} from "@/lib/v1-boundary";
import {recordDetail,recordUpdate} from "@/lib/v1-crm-records";
type P={params:Promise<{contactId:string}>};
export async function GET(req:Request,{params}:P){const {contactId}=await params;return keyHandler(req,a=>recordDetail(a,"contacts",contactId));}
export async function PUT(req:Request,{params}:P){const {contactId}=await params;return keyHandler(req,a=>recordUpdate(req,a,"contacts",contactId));}
export async function DELETE(req:Request,{params}:P){const {contactId}=await params;return keyHandler(req,a=>recordUpdate(req,a,"contacts",contactId,true));}
