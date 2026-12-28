// A single static HTML response avoids exposing bearer-path or Prisma fields through hydration.
// No JavaScript, remote assets, forms, HTML message payloads or client-side tracking.
export const portalMessageHeaders={
    "Content-Type":"text/html; charset=utf-8",
    "Cache-Control":"private, no-store, max-age=0",
    "Referrer-Policy":"no-referrer",
    "X-Robots-Tag":"noindex, nofollow",
    "X-Content-Type-Options":"nosniff",
    "Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
};
const escape=(value:string|null|undefined)=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
const color=(value:string|null)=>value&&/^#[0-9a-fA-F]{6}$/.test(value)?value:"#EA472F";
function shell(title:string,primary:string,content:string){
    return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><title>'+escape(title)+'</title><style>:root{color-scheme:light dark;--primary:'+color(primary)+'}body{margin:0;background:#f3f5f7;color:#172033;font:16px/1.65 system-ui,sans-serif}main{box-sizing:border-box;max-width:48rem;margin:clamp(1rem,5vw,4rem) auto;padding:clamp(1.3rem,5vw,2.75rem);background:#fff;border-radius:1rem;border-top:5px solid var(--primary);box-shadow:0 12px 38px #17203312;overflow-wrap:anywhere}header{font-weight:650;color:var(--primary);border-bottom:1px solid #d8dce3;padding-bottom:1rem;margin-bottom:1.5rem}h1{font-size:clamp(1.4rem,5vw,2rem);line-height:1.3}small{color:#526074}.body{white-space:pre-wrap;margin-top:1.25rem}@media(prefers-color-scheme:dark){body{background:#101722;color:#e9edf3}main{background:#202b3b}header{color:#e9edf3;border-color:#566173}small{color:#bcc6d6}}</style></head><body>'+content+'</body></html>';
}
export function renderPortalDenied(){
    return shell("Message unavailable","#EA472F",'<main data-uoc-portal-denied="true"><h1>This message link is unavailable.</h1><p>Contact the sender for a current link.</p></main>');
}
type MessageView={name:string|null;primary:string|null;welcome:string|null;greeting:string|null;subject:string|null;body:string|null;sender:string|null;sentAt:Date|null};
export function renderPortalMessage(m:MessageView){
    const title=m.name||"Message Portal";
    const content=m.subject===null?'<h1>No messages available.</h1>':'<h1>'+escape(m.subject)+'</h1>'+
        (m.sender?'<p><small>From '+escape(m.sender)+'</small></p>':'')+
        (m.sentAt?'<p><small>'+escape(m.sentAt.toISOString().slice(0,10))+'</small></p>':'')+
        '<div class="body">'+escape(m.body)+'</div>';
    return shell(title,color(m.primary),'<main><header>'+escape(title)+'</header>'+
        (m.greeting?'<p>Hello '+escape(m.greeting)+',</p>':'')+
        (m.welcome?'<p>'+escape(m.welcome)+'</p>':'')+content+'</main>');
}
