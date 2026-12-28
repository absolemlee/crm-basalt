import {portalList,portalSave} from "@/lib/portal-management";
export async function GET(req:Request){return portalList(req);}
export async function POST(req:Request){return portalSave(req);}
