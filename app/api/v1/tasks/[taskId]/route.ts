import {prismadb} from "@/lib/prisma";
import {apiSuccess} from "@/lib/api-response";
import {keyHandler,ownedTask,taskView,updateTask,confirmKey} from "@/lib/v1-boundary";
type P={params:Promise<{taskId:string}>};
export async function GET(req:Request,{params}:P){const {taskId}=await params;return keyHandler(req,async a=>{const t=await taskView(prismadb,a,await ownedTask(prismadb,a,taskId));await confirmKey(prismadb,a);return apiSuccess(t);});}
export async function PUT(req:Request,{params}:P){const {taskId}=await params;return keyHandler(req,a=>updateTask(req,a,taskId));}
