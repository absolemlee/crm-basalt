import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {browserList,browserDetail,createAccount,updateAccount,archiveAccount,readDefinitions,writeDefinitions,crmSelectors,browserOppWrite} from "@/lib/browser-crm";
type P={params:Promise<{accountId:string}>};
export async function GET(req:Request,{params}:P){const {accountId}=await params;return projectHandler(req,async a=>projectResponse({account:await browserDetail(a,"accounts",accountId)}));}
export async function DELETE(req:Request,{params}:P){const {accountId}=await params;return projectHandler(req,a=>archiveAccount(a,accountId));}
