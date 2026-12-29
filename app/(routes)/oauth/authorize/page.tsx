"use client";
import {useEffect,useState} from "react";
import {useSearchParams} from "next/navigation";
import {Button} from "@/components/ui/button";
type Consent={client:string;redirectUri:string;scope:string;access:string};
export default function ConsentPage(){
 const intent=useSearchParams().get("intent"),[data,setData]=useState<Consent|null>(null),[message,setMessage]=useState("Checking request…"),[busy,setBusy]=useState(false);
 useEffect(()=>{let alive=true;setData(null);if(!intent){setMessage("Start with a registered application.");return;}fetch("/api/oauth/generate-code?intent="+encodeURIComponent(intent),{cache:"no-store"}).then(async r=>{if(!r.ok)throw Error();return r.json()}).then(d=>{if(alive){setData(d);setMessage("");}}).catch(()=>{if(alive)setMessage("This request is unavailable. Sign in and restart from the registered application.");});return()=>{alive=false};},[intent]);
 async function approve(){if(!intent||!data||busy)return;setBusy(true);try{
  const res=await fetch("/api/oauth/generate-code",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({intent,approve:true})}),j=await res.json();if(!res.ok||typeof j.redirect!=="string")throw Error();
  const callback=new URL(j.redirect),registered=new URL(data.redirectUri);if(callback.origin!==registered.origin||callback.pathname!==registered.pathname||callback.protocol!=="https:")throw Error();window.location.replace(callback.toString());
 }catch{setMessage("Could not authorize. Restart from the registered application.");setBusy(false);}}
 return <main className="fixed inset-0 z-[10000] flex items-center justify-center bg-slate-900 text-white p-6"><section className="max-w-lg rounded-xl border border-white/20 p-6"><h1 className="text-xl font-semibold">Authorize application</h1>{data&&<><p className="mt-4">{data.client} requests read-only access to {data.access.toLowerCase()} for 15 minutes.</p><p className="break-all text-sm mt-2">Callback: {data.redirectUri}</p><p className="mt-2 text-sm">Scope: {data.scope}. No calling, sending, or record changes are authorized.</p><Button disabled={busy} onClick={approve} className="mt-4">Approve</Button><Button disabled={busy} variant="secondary" className="ml-2" onClick={()=>{setData(null);setMessage("Authorization cancelled.");}}>Cancel</Button></>}<p className="mt-3">{message}</p></section></main>;
}
