import {serverTask} from "@/lib/project-task-boundary";
import {currentInsightCount} from "@/lib/scoped-insights";
export const getContractsCount=async()=>serverTask(0,a=>currentInsightCount(a,"contracts"));
