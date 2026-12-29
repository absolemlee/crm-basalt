"use server";
import {serverTask} from "@/lib/project-task-boundary";
import {invoiceActivity} from "@/lib/invoice-boundary";
export const getInvoiceActivity=async(id:string)=>serverTask([] as Awaited<ReturnType<typeof invoiceActivity>>,a=>invoiceActivity(a,id));
