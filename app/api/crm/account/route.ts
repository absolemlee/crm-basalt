import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {browserList,browserDetail,createAccount,updateAccount,archiveAccount,readDefinitions,writeDefinitions,crmSelectors,browserOppWrite} from "@/lib/browser-crm";
export const GET=(req:Request)=>projectHandler(req,async a=>projectResponse(await browserList(a,"accounts")));
export const POST=(req:Request)=>projectHandler(req,async a=>createAccount(a,await boundedJson(req)));
export const PUT=(req:Request)=>projectHandler(req,async a=>updateAccount(a,await boundedJson(req)));
