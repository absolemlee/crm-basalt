import {serverTask} from "@/lib/project-task-boundary";
import {currentInsightCount} from "@/lib/scoped-insights";
export const getActiveUsersCount=async()=>serverTask(0,a=>currentInsightCount(a,"users"));
