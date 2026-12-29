import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {scopedSearch} from "@/lib/scoped-insights";
export const POST=(req:Request)=>projectHandler(req,async a=>{const x=await boundedJson(req);return projectResponse({data:await scopedSearch(a,x.data)});});
