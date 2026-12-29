"use server";
import {serverTask} from "@/lib/project-task-boundary";
import {scopedRows} from "@/lib/scoped-insights";
import {format,subDays} from "date-fns";
export const getRevenueSparkline=async()=>serverTask([] as number[],async a=>{
 const now=new Date(),rows=await scopedRows(a,"opportunities",{from:subDays(now,30)});if(rows.truncated)return[];
 const daily:Record<string,number>={};for(let i=30;i>=0;i--)daily[format(subDays(now,i),"yyyy-MM-dd")]=0;
 for(const o of rows.rows){if(o.status!=="ACTIVE"||(o.currency||o.currency_code||"USD")!=="USD"||!o.createdAt||!Number.isSafeInteger(o.expected_revenue)||o.expected_revenue<0)continue;const day=format(o.createdAt,"yyyy-MM-dd");if(day in daily)daily[day]+=o.expected_revenue;}
 return Object.values(daily);
});
