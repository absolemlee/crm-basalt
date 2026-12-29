import {projectHandler,projectResponse,removeSection} from "@/lib/project-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
export const DELETE=(req:Request)=>projectHandler(req,async a=>removeSection(a,(await boundedJson(req)).id));
