import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {listPools,poolDetail,renamePool,createPool,archivePool,poolMembers,setMember,poolDirectory,poolLeadList,readCandidates,addPoolLead,removePoolLead,assignCandidates,manualResources,manualPool,mergePools} from "@/lib/lead-pool-boundary";
export const POST=(req:Request)=>projectHandler(req,async a=>projectResponse(await manualPool(a,await boundedJson(req))));
