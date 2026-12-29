import {prismadb} from "@/lib/prisma";
import {confirmActor,problem} from "@/lib/campaign-policy";
import type {MailboxActor} from "@/lib/mailbox-sync";
import {scopedRows} from "@/lib/scoped-insights";
import {plain} from "@/lib/brand-boundary";
const integer=(v:string|null,def:number,max:number)=>{if(v===null)return def;if(!/^\d{1,3}$/.test(v)||Number(v)<1||Number(v)>max)return problem(400,"Invalid report range");return Number(v);};
const key=(v:Date)=>v.toISOString().slice(0,7);
const usd=(o:any)=>(o.currency||o.currency_code||"USD")==="USD"&&Number.isSafeInteger(o.expected_revenue)&&o.expected_revenue>=0;
async function wonStageSet(){
 // CRM marks won at a closed opportunity and explicit won stage; never count CLOSED_LOST as revenue.
 const stages=await prismadb.crm_Opportunities_Sales_Stages.findMany({where:{OR:[{name:{equals:"Won",mode:"insensitive"}},{name:{equals:"Closed Won",mode:"insensitive"}},{name:{equals:"CLOSED_WON",mode:"insensitive"}}]},take:10,select:{id:true}});
 return new Set(stages.map((s:{id:string})=>s.id));
}
export async function scopedClv(req:Request,a:MailboxActor){
 const url=new URL(req.url),limit=integer(url.searchParams.get("limit"),50,100),sort=url.searchParams.get("sort")??"clv";
 if(!["clv","deals","tenure","avg_deal","health"].includes(sort))return problem(400,"Invalid sort");
 const [acc,opps,won]=await Promise.all([scopedRows(a,"accounts"),scopedRows(a,"opportunities"),wonStageSet()]);
 let partial=acc.truncated||opps.truncated;const now=Date.now(),accounts=[];
 for(const r of acc.rows){const all=opps.rows.filter(o=>o.account===r.id),deals=all.filter(o=>o.status==="CLOSED"&&won.has(o.sales_stage));
 if(!deals.length)continue;
 const eligible=deals.filter(usd);if(eligible.length!==deals.length)partial=true;if(!eligible.length)continue;
 const totalRevenue=eligible.reduce((s,o)=>s+o.expected_revenue,0),dealCount=eligible.length,avgDealSize=Math.round(totalRevenue/dealCount),tenureMonths=Math.max(1,Math.round((now-+(r.createdAt??new Date(now)))/(30.44*86400000))),monthlyRate=Math.round(totalRevenue/tenureMonths);
 const last=Math.max(...eligible.map(o=>+(o.close_date??o.createdAt??new Date(now)))),daysSinceLastDeal=Math.max(0,Math.round((now-last)/86400000)),healthScore=Math.round(Math.max(0,100-daysSinceLastDeal/3)*.4+Math.min(100,dealCount/tenureMonths*200)*.3+Math.min(100,avgDealSize/10000*100)*.3);
 accounts.push({id:r.id,name:plain(r.name,255),type:plain(r.type,64),totalRevenue,dealCount,avgDealSize,tenureMonths,monthlyRate,annualValue:monthlyRate*12,winRate:Math.round(dealCount/all.length*100),daysSinceLastDeal,healthScore,totalOpportunities:all.length});
 }
 const revenues=accounts.map(a=>a.totalRevenue).sort((a,b)=>a-b),totalCustomers=accounts.length,totalLifetimeValue=revenues.reduce((s,x)=>s+x,0),medianCLV=revenues.length?(revenues[Math.floor((revenues.length-1)/2)]+revenues[Math.ceil((revenues.length-1)/2)])/2:0;
 const top=revenues.slice(-Math.ceil(totalCustomers*.2)).reduce((s,x)=>s+x,0);
 const field=sort==="deals"?"dealCount":sort==="tenure"?"tenureMonths":sort==="avg_deal"?"avgDealSize":sort==="health"?"healthScore":"totalRevenue";
 accounts.sort((x,y)=>y[field]-x[field]);
 await confirmActor(prismadb,a);
 return {accounts:accounts.slice(0,limit),partial:partial||accounts.length>limit,basis:"Recorded won opportunity estimates in USD; not verified payments",aggregate:{totalCustomers,totalLifetimeValue,avgCLV:totalCustomers?Math.round(totalLifetimeValue/totalCustomers):0,medianCLV,avgHealthScore:totalCustomers?Math.round(accounts.reduce((s,r)=>s+r.healthScore,0)/totalCustomers):0,distribution:{q1:revenues[Math.floor(revenues.length*.25)]??0,median:medianCLV,q3:revenues[Math.floor(revenues.length*.75)]??0},paretoInsight:"Top 20% of visible customers represent "+(totalLifetimeValue?Math.round(top/totalLifetimeValue*100):0)+"% of recorded won value"}};
}
export async function scopedCohort(req:Request,a:MailboxActor){
 const url=new URL(req.url),months=integer(url.searchParams.get("months"),12,24),metric=url.searchParams.get("metric")??"deals";
 if(!["deals","revenue","retention"].includes(metric))return problem(400,"Invalid metric");
 const now=new Date(),start=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()-months+1,1));
 const [acc,opps]=await Promise.all([scopedRows(a,"accounts",{from:start,to:now}),scopedRows(a,"opportunities",{from:start,to:now})]);
 let partial=acc.truncated||opps.truncated;const cohorts:Record<string,{ids:Set<string>;label:string}>={};
 for(const r of acc.rows){if(!r.createdAt)continue;const date=new Date(r.createdAt),k=key(date);if(!cohorts[k])cohorts[k]={ids:new Set(),label:date.toLocaleDateString("en-US",{month:"short",year:"numeric",timeZone:"UTC"})};cohorts[k].ids.add(r.id);}
 const output=Object.entries(cohorts).sort(([x],[y])=>x.localeCompare(y)).map(([k,c])=>{
  const base=new Date(k+"-01T00:00:00Z"),data:Record<number,{value:number;pct:number}>={};
  for(let i=0;i<months;i++){const from=new Date(Date.UTC(base.getUTCFullYear(),base.getUTCMonth()+i,1)),to=new Date(Date.UTC(base.getUTCFullYear(),base.getUTCMonth()+i+1,1));if(from>now)break;
   const rows=opps.rows.filter(o=>c.ids.has(o.account)&&o.createdAt>=from&&o.createdAt<to);
   const active=new Set(rows.map(o=>o.account)).size;let value=metric==="retention"?active:rows.length;
   if(metric==="revenue"){const v=rows.filter(usd);if(v.length!==rows.length)partial=true;value=v.reduce((s,o)=>s+o.expected_revenue,0);}
   data[i]={value,pct:Math.round(active/c.ids.size*100)};
  }return {key:k,label:c.label,accountCount:c.ids.size,months:data};
 });
 await confirmActor(prismadb,a);return {metric,months,cohorts:output,totalAccounts:acc.rows.length,partial,basis:metric==="revenue"?"Recorded USD opportunity estimates, not payments":"Visible account activity"};
}
