import {serverTask} from "@/lib/project-task-boundary";
import {currentInsightCount} from "@/lib/scoped-insights";
export const getContactCount=async()=>serverTask(0,a=>currentInsightCount(a,"contacts"));
