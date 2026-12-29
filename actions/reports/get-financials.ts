"use server";
import {serverTask} from "@/lib/project-task-boundary";
import {scopedRows} from "@/lib/scoped-insights";
import {invoiceAmount} from "@/lib/invoice-boundary";
import {prismadb} from "@/lib/prisma";
import {isObjectId} from "@/lib/tenant-policy";
export const getFinancialsByMonth=async(from?:Date,to?:Date,departmentId?:string)=>serverTask([] as {name:string,Revenue:number}[],async a=>{
 const year=new Date().getFullYear(),res=await scopedRows(a,"invoices",{from:from??new Date(year,0,1),to:to??new Date(year+1,0,1)});if(res.truncated)return[];
 if(departmentId&&departmentId!=="all"&&!isObjectId(departmentId))return [];
 const totals:Record<string,number>={};for(const i of res.rows){if(departmentId&&departmentId!=="all"&&(!i.assigned_user_id||!await prismadb.users.findFirst({where:{id:i.assigned_user_id,team_id:a.teamId,department_id:departmentId},select:{id:true}})))continue;
 if(i.invoice_currency!=="USD")continue;try{const c=Math.round(Number(invoiceAmount(i.invoice_amount))*100),month=i.date_created.toLocaleString("default",{month:"long",year:"numeric"});totals[month]=(totals[month]??0)+c;}catch{}}
 return Object.entries(totals).map(([name,cents])=>({name,Revenue:cents/100}));
});
export const getContractsStats=async(from?:Date,to?:Date)=>serverTask({totalValue:0,activeCount:0,count:0},async a=>{
 const r=await scopedRows(a,"contracts",{from,to});if(r.truncated)return {totalValue:0,activeCount:0,count:0};
 return {totalValue:r.rows.reduce((s,x)=>s+(Number.isSafeInteger(x.value)&&x.value>=0?x.value:0),0),activeCount:r.rows.filter(x=>["SIGNED","INPROGRESS"].includes(x.status)).length,count:r.rows.length};
});
