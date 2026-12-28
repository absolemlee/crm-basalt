"use server";
import {serverTask} from "@/lib/project-task-boundary";
import {scopedRows} from "@/lib/scoped-insights";
import {invoiceAmount} from "@/lib/invoice-boundary";
import {prismadb} from "@/lib/prisma";
import {startOfMonth,endOfMonth,differenceInDays} from "date-fns";
export const getRevenuePacing=async()=>serverTask(null as null|{currentRevenue:number;targetRevenue:number;projectedEOM:number;daysRemaining:number;progress:number},async a=>{
 if(!a.isAdmin)return null;
 const now=new Date(),start=startOfMonth(now),end=endOfMonth(now),days=differenceInDays(end,start)+1,current=differenceInDays(now,start)+1;
 const rows=await scopedRows(a,"invoices",{from:start,to:end});if(rows.truncated)return null;
 let cents=0;for(const i of rows.rows){if(i.invoice_currency!=="USD")return null;try{cents+=Math.round(Number(invoiceAmount(i.invoice_amount))*100);}catch{return null;}}
 const team=await prismadb.team.findFirst({where:{id:a.teamId},select:{revenue_target:true}});if(!team)return null;
 const currentRevenue=cents/100,targetRevenue=team.revenue_target;
 return {currentRevenue,targetRevenue,projectedEOM:currentRevenue/current*days,daysRemaining:days-current,progress:targetRevenue>0?currentRevenue/targetRevenue*100:0};
});
