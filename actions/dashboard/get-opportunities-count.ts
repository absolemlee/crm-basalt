import {serverTask} from "@/lib/project-task-boundary";
import {currentInsightCount} from "@/lib/scoped-insights";
export const getOpportunitiesCount=async()=>serverTask(0,a=>currentInsightCount(a,"opportunities"));
