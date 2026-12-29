import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {listPools,poolDetail,renamePool,createPool,archivePool,poolMembers,setMember,poolDirectory,poolLeadList,readCandidates,addPoolLead,removePoolLead,assignCandidates,manualResources,manualPool,mergePools} from "@/lib/lead-pool-boundary";
export const GET=(req:Request)=>projectHandler(req,async a=>projectResponse({pools:await listPools(a)}));
export const POST=(req:Request)=>projectHandler(req,async a=>projectResponse(await createPool(a,await boundedJson(req)),201));
export const DELETE=(req:Request)=>projectHandler(req,async a=>{const q=new URL(req.url).searchParams;return projectResponse(await archivePool(a,q.get("poolId"),q.get("deleteAccounts")==="true"));});
