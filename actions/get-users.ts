"use server";

import { prismadb } from "@/lib/prisma";
import {scopedRows} from "@/lib/scoped-insights";
import {serverTask} from "@/lib/project-task-boundary";
import { Team } from "@prisma/client";
import { getCurrentUserTeamId } from "@/lib/team-utils";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";

//Get all users for admin module (Scoped to Team)
export const getUsers = async () => {
  const session = await getServerSession(authOptions);
  const teamInfo = await getCurrentUserTeamId();
  const teamId = teamInfo?.teamId;

  if (!teamId) return [];

  // Fetch users without the invalid defined relation
  const data = await (prismadb.users as any).findMany({
    where: {
      OR: [
        { team_id: teamId },
        { assigned_team: { parent_id: teamId } }
      ]
    },
    include: {
      assigned_team: true
    },
    orderBy: {
      created_on: "desc",
    },
  });

  // Extract all department IDs
  const departmentIds = data
    .map((user: any) => user.department_id)
    .filter((id: any) => id); // Filter out null/undefined

  // Fetch departments if there are any
  let departments: Team[] = [];
  if (departmentIds.length > 0) {
    departments = await prismadb.team.findMany({
      where: {
        id: { in: departmentIds },
        // @ts-ignore - Resolving IDE sync issue, field exists in generated client
        team_type: 'DEPARTMENT'
      }
    });
  }

  // Create a map for quick lookup
  const deptMap = new Map(departments.map((d: any) => [d.id, d]));

  // Attach assigned_department to users
  const enrichedData = data.map((user: any) => {
    const copy = { ...user };
    if (user.department_id && deptMap.has(user.department_id)) {
      copy.assigned_department = deptMap.get(user.department_id);
    } else {
      copy.assigned_department = null;
    }
    return copy;
  });

  return enrichedData;
};

//Get active users for Selects in app etc (Scoped to Team)
export const getActiveUsers = async () => {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return [];

  const teamInfo = await getCurrentUserTeamId();
  const teamId = teamInfo?.teamId;

  if (!teamId) {
    // Fallback for platform admins who might not be in a specific team but need access
    const isAdmin = (session.user as any).isAdmin || (session.user as any).role === "PLATFORM_ADMIN";
    if (isAdmin) {
      return await prismadb.users.findMany({
        where: { userStatus: "ACTIVE" },
        orderBy: { created_on: "desc" }
      });
    }
    return [];
  }

  const data = await prismadb.users.findMany({
    orderBy: {
      created_on: "desc",
    },
    where: {
      userStatus: "ACTIVE",
      OR: [
        { team_id: teamId },
        { assigned_team: { parent_id: teamId } }
      ]
    },
  });
  return data;
};

//Get new users by month for chart
export const getUsersByMonthAndYear=async(year:number)=>Number.isSafeInteger(year)&&year>=1900&&year<=2100?getUsersByMonth(new Date(year,0,1),new Date(year+1,0,1)):[];
export const getUsersByMonth=async(from?:Date,to?:Date)=>serverTask([] as {name:string,Number:number}[],async a=>{
 const year=new Date().getFullYear(),start=from??new Date(year,0,1),end=to??new Date(year+1,0,1);if(!(start instanceof Date)||!(end instanceof Date)||!Number.isFinite(+start)||!Number.isFinite(+end)||start>end)return[];
 const r=await scopedRows(a,"users");if(r.truncated)return[];
 const counts:Record<string,number>={};for(const u of r.rows){if(!u.created_on||u.created_on<start||u.created_on>end)continue;const month=new Date(u.created_on).toLocaleString("default",{month:"long",year:"numeric"});counts[month]=(counts[month]??0)+1;}return Object.entries(counts).map(([name,Number])=>({name,Number}));
});

export const getUsersCountOverall = async (startDate?: Date, endDate?: Date) => {
  const teamInfo = await getCurrentUserTeamId();
  const teamId = teamInfo?.teamId;

  if (!teamId) return [];

  const whereClause: any = {
    OR: [
      { team_id: teamId },
      { assigned_team: { parent_id: teamId } }
    ]
  };

  if (startDate && endDate) {
    whereClause.created_on = {
      gte: startDate,
      lte: endDate,
    };
  }

  const users = await prismadb.users.findMany({
    where: whereClause,
    select: {
      created_on: true,
    },
    orderBy: {
      created_on: "asc",
    }
  });

  if (!users) {
    return [];
  }

  const usersByMonth = users.reduce((acc: any, user: any) => {
    if (!user.created_on) return acc;

    const date = new Date(user.created_on);
    const yearMonth = `${date.getFullYear()}-${date.getMonth() + 1}`;

    acc[yearMonth] = (acc[yearMonth] || 0) + 1;

    return acc;
  }, {});

  const chartData = Object.keys(usersByMonth).map((yearMonth: any) => {
    const [year, month] = yearMonth.split("-");
    const dateObj = new Date(parseInt(year), parseInt(month) - 1);
    return {
      year: parseInt(year),
      month: parseInt(month),
      name: `${dateObj.toLocaleString("default", { month: "short" })} ${year}`,
      Number: usersByMonth[yearMonth],
    };
  });

  return chartData;
};
