import {NextResponse} from "next/server";
export async function GET(){return new NextResponse("Legacy consent verification retired; request a fresh verified consent flow.",{status:410,headers:{"Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Robots-Tag":"noindex"}});}
