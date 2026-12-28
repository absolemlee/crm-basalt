import ExcelJS from "exceljs";
import {prismadb} from "@/lib/prisma";
import {actor,boundaryError} from "@/lib/brand-boundary";
import {confirmActor,problem} from "@/lib/campaign-policy";
import {managedForm,listSubmissions} from "@/lib/form-boundary";
export async function POST(req:Request,{params}:{params:Promise<{formId:string}>}){try{
 const a=await actor(req),id=(await params).formId;await managedForm(prismadb,a,id);
 const rows=await listSubmissions(a,id,1001,false);if(rows.length>1000)return problem(409,"Export exceeds bounded limit");if(!rows.length)return problem(404,"No submissions found");
 const wb=new ExcelJS.Workbook(),sheet=wb.addWorksheet("Submissions");
 const keys=Array.from(new Set(rows.flatMap(r=>Object.keys(r.data)))).slice(0,50);
 sheet.addRow(["ID","Submitted at",...keys]);for(const r of rows)sheet.addRow([r.id,r.createdAt.toISOString(),...keys.map(k=>String(r.data[k]??""))]);
 const buffer=await wb.xlsx.writeBuffer();await confirmActor(prismadb,a);await managedForm(prismadb,a,id);
 return new Response(new Uint8Array(buffer),{headers:{"Content-Type":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet","Content-Disposition":"attachment; filename=submissions.xlsx","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
}catch(e){return boundaryError(e);}}
