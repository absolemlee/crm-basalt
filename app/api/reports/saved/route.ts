import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {boundedJson} from "@/lib/public-intake-boundary";
import {listReports,saveNote,saveVisual} from "@/lib/report-boundary";
export const GET=(req:Request)=>projectHandler(req,async a=>projectResponse({reports:await listReports(a)}));
export const POST=(req:Request)=>projectHandler(req,async a=>{const x=await boundedJson(req),{kind,...body}=x;return projectResponse(kind==="visual"?await saveVisual(a,body):await saveNote(a,body),201);});
