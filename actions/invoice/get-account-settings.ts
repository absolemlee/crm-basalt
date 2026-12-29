import {serverTask} from "@/lib/project-task-boundary";
import {prismadb} from "@/lib/prisma";
import type {MyAccount} from "@prisma/client";
export const getAccountSettings=()=>serverTask(null as MyAccount|null,async a=>{if(!a.isAdmin)return null;const rows:MyAccount[]=await prismadb.myAccount.findMany({where:{team_id:a.teamId},take:2});return rows.length===1?rows[0]:null;});
