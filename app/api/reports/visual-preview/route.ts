import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {visualPreview} from "@/lib/scoped-insights";
export const POST=(req:Request)=>projectHandler(req,async a=>projectResponse(await visualPreview(a,await boundedJson(req))));
