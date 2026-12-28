"use server";
import {supportInbox} from "@/lib/platform-support";
export async function getSupportTickets(limit=20){try{return await supportInbox(limit);}catch{return [];}}
