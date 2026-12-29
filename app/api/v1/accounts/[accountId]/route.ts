import {keyHandler} from "@/lib/v1-boundary";
import {recordDetail,recordUpdate} from "@/lib/v1-crm-records";
type P={params:Promise<{accountId:string}>};
export async function GET(req:Request,{params}:P){const {accountId}=await params;return keyHandler(req,a=>recordDetail(a,"accounts",accountId));}
export async function PUT(req:Request,{params}:P){const {accountId}=await params;return keyHandler(req,a=>recordUpdate(req,a,"accounts",accountId));}
export async function DELETE(req:Request,{params}:P){const {accountId}=await params;return keyHandler(req,a=>recordUpdate(req,a,"accounts",accountId,true));}
