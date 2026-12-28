import {serverTask} from "@/lib/project-task-boundary";
import {getInvoiceData} from "@/lib/invoice-boundary";
export const getInvoice=(id:string)=>serverTask(null as Awaited<ReturnType<typeof getInvoiceData>>|null,a=>getInvoiceData(a,id));
