import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {browserList,browserDetail,createAccount,updateAccount,archiveAccount,readDefinitions,writeDefinitions,crmSelectors,browserOppWrite} from "@/lib/browser-crm";
export async function GET(req:Request,{params}:{params:Promise<{kind:string;recordId:string}>}){const {kind,recordId}=await params;return projectHandler(req,async a=>{if(!["accounts","contacts","leads","opportunities","contracts"].includes(kind))return projectResponse({error:"Unknown record kind"},404);return projectResponse({record:await browserDetail(a,kind as any,recordId)});});}
