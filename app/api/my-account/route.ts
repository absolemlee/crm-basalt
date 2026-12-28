import {projectHandler} from "@/lib/project-boundary";
import {companySettings} from "@/lib/invoice-company";
export const POST=(req:Request)=>projectHandler(req,a=>companySettings(req,a,"POST"));
export const PUT=(req:Request)=>projectHandler(req,a=>companySettings(req,a,"PUT"));
