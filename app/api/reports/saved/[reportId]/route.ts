import {projectHandler,projectResponse} from "@/lib/project-boundary";
import {reportDetail,archiveReport} from "@/lib/report-boundary";
type P={params:Promise<{reportId:string}>};
export async function GET(req:Request,{params}:P){const {reportId}=await params;return projectHandler(req,async a=>projectResponse({report:await reportDetail(a,reportId)}));}
export async function DELETE(req:Request,{params}:P){const {reportId}=await params;return projectHandler(req,async a=>projectResponse(await archiveReport(a,reportId)));}
