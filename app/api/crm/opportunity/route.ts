import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {browserList,browserDetail,createAccount,updateAccount,archiveAccount,readDefinitions,writeDefinitions,crmSelectors,browserOppWrite} from "@/lib/browser-crm";
export const GET=(req:Request)=>projectHandler(req,async a=>projectResponse(await crmSelectors(a)));
export const POST=(req:Request)=>projectHandler(req,async a=>browserOppWrite(a,await boundedJson(req),false));
export const PUT=(req:Request)=>projectHandler(req,async a=>browserOppWrite(a,await boundedJson(req),true));
