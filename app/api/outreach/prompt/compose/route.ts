import {storedPrompt} from "@/lib/prompt-boundary";
export const POST=(req:Request)=>storedPrompt(req,"email");
