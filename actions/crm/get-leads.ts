"use server";

import { prismadb } from "@/lib/prisma";
import {serverTask} from "@/lib/project-task-boundary";
import {scopedRows} from "@/lib/scoped-insights";
import {isObjectId} from "@/lib/tenant-policy";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getCurrentUserTeamId } from "@/lib/team-utils";

export const getLeads = async () => {
  const session = await getServerSession(authOptions);

  if (!session?.user?.id) {
    return [];
  }

  // Get user to check admin status
  const user = await prismadb.users.findUnique({
    where: { id: session.user.id },
    select: { is_admin: true, is_account_admin: true },
  });

  // Admins see all leads, regular users see only their assigned leads
  const teamInfo = await getCurrentUserTeamId();

  // If no team and not global admin, return empty
  if (!teamInfo?.teamId && !teamInfo?.isGlobalAdmin) {
    return [];
  }

  const whereClause: any = {};

  if (teamInfo?.teamId) {
            whereClause.team_id = teamInfo.teamId;
        }

  // If not admin/account_admin, restrict to assigned_to within the team
  if (!user?.is_admin && !user?.is_account_admin) {
    whereClause.assigned_to = session.user.id;
  }

  const data = await prismadb.crm_Leads.findMany({
    where: whereClause,
    include: {
      assigned_to_user: {
        select: {
          name: true,
        },
      },
      opportunities: {
        include: {
          quotes: {
            select: {
              id: true,
              title: true,
              totalAmount: true,
            },
          },
          assigned_account: true,
        },
      },
    },
    orderBy: {
      createdAt: "desc",
    },
  });
  return data;
};

//Get leads by month for chart
export const getLeadsByMonth=async(from?:Date,to?:Date,departmentId?:string)=>serverTask([] as {name:string,Number:number}[],async a=>{
 const r=await scopedRows(a,"leads",{from,to});if(r.truncated)return [];
 const counts:Record<string,number>={};for(const o of r.rows){if(departmentId&&departmentId!=="all"&&(!isObjectId(departmentId)||o.assigned_department_id!==departmentId))continue;
 if(!o.createdAt)continue;const month=new Date(o.createdAt).toLocaleString("default",{month:"long",year:"numeric"});counts[month]=(counts[month]??0)+1;}
 return Object.entries(counts).map(([name,Number])=>({name,Number}));
});
