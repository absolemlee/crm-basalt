import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {reportReviews} from "@/lib/report-boundary";
export async function GET(req:Request,{params}:{params:Promise<{reportId:string}>}){const {reportId}=await params;return projectHandler(req,async a=>projectResponse({reviews:await reportReviews(a,reportId)}));}
