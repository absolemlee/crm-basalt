import {serverTask} from "@/lib/project-task-boundary";
import {browserDefinitions} from "@/lib/browser-crm";
import type {CustomFieldDefinition} from "@/lib/crm/custom-field-defaults";
export const getAccountFields=()=>serverTask([] as CustomFieldDefinition[],async a=>await browserDefinitions(a) as CustomFieldDefinition[]);
