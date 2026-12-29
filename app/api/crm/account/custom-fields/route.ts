import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {browserList,browserDetail,createAccount,updateAccount,archiveAccount,readDefinitions,writeDefinitions,crmSelectors,browserOppWrite} from "@/lib/browser-crm";
export const GET=(req:Request)=>projectHandler(req,a=>readDefinitions(a));
export const PUT=(req:Request)=>projectHandler(req,async a=>writeDefinitions(a,await boundedJson(req)));
