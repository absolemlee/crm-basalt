const assert = require('node:assert/strict');
const { PrismaClient } = require('@prisma/client');
const { randomBytes, createHash } = require('node:crypto');
const bcrypt = require('bcryptjs');
const { enrolled, mfaCode } = require('./privileged-fixture.cjs');
const db = new PrismaClient(), base = 'http://127.0.0.1:3000';
const suffix = () => randomBytes(12).toString('hex');
function client() {
    const cookies = new Map();
    return async (path, opts = {}) => {
        const headers = new Headers(opts.headers);
        if (cookies.size) headers.set('cookie', [...cookies].map(([k, v]) => k + '=' + v).join('; '));
        const res = await fetch(base + path, { ...opts, headers, redirect: 'manual', signal: AbortSignal.timeout(120000) });
        for (const c of res.headers.getSetCookie()) {
            const part = c.split(';')[0], i = part.indexOf('='), k = part.slice(0, i), v = part.slice(i + 1);
            if (v) cookies.set(k, v); else cookies.delete(k);
        }
        return res;
    };
}
async function fixture(team, role = 'MEMBER') {
    const password = suffix() + suffix(), user = await db.users.create({ data: {
        name: 'Phase 6 synthetic source', email: suffix() + '@example.invalid',
        team_id: team, team_role: role, userStatus: 'ACTIVE',
        password: await bcrypt.hash(createHash('sha256').update(password).digest('hex'), 12),
        termsAccepted: true, ...enrolled(role),
    } });
    const req = client(), csrf = await (await req('/api/auth/csrf')).json();
    const login = await req('/api/auth/callback/credentials', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ csrfToken: csrf.csrfToken, email: user.email, password, mfaCode: await mfaCode(user), callbackUrl: base + '/sign-in', json: 'true' }) });
    assert.ok(login.status < 400);
    assert.equal((await (await req('/api/auth/session')).json()).user?.id, user.id);
    return { user, req };
}
const endpoint = '/api/uoc/interactions/source';
function path(kind, id) { return endpoint + '?' + new URLSearchParams({kind, id}); }
async function expect(req, url, status) {
    const res = await req(url), json = await res.json();
    assert.equal(res.status, status, url + ': ' + JSON.stringify(json).slice(0, 400));
    assert.match(res.headers.get('cache-control') || '', /no-store/);
    return json;
}
async function view(req, kind, row, channel, direction, status) {
    const projected = await expect(req, path(kind, row.id), 200);
    assert.deepEqual(Object.keys(projected).sort(), ['source_kind','source_record_id','channel','direction','status','occurred_at','status_updated_at'].sort());
    assert.equal(projected.source_kind, kind); assert.equal(projected.source_record_id, row.id);
    assert.equal(projected.channel, channel); assert.equal(projected.direction, direction); assert.equal(projected.status, status);
    assert.ok(Number.isFinite(Date.parse(projected.occurred_at)));
    assert.ok(!JSON.stringify(projected).includes('SENSITIVE'));
    return projected;
}
async function main() {
    assert.equal(process.env.DATABASE_URL, 'mongodb://mongo:27017/uoc_dev?replicaSet=uocdev');
    const a = await db.team.create({ data: { name: 'Phase 6 channel A', slug: 'phase6-channel-a-' + suffix() } });
    const b = await db.team.create({ data: { name: 'Phase 6 channel B', slug: 'phase6-channel-b-' + suffix() } });
    const [owner, peer, admin, foreign] = await Promise.all([fixture(a.id), fixture(a.id), fixture(a.id, 'ADMIN'), fixture(b.id, 'ADMIN')]);
    const lead = await db.crm_Leads.create({ data: { lastName: 'Phase 6 source lead', email: suffix() + '@example.invalid', assigned_to: owner.user.id, team_id: a.id } });
    const foreignLead = await db.crm_Leads.create({ data: { lastName: 'Phase 6 foreign lead', email: suffix() + '@example.invalid', assigned_to: foreign.user.id, team_id: b.id } });
    const mailbox = await db.crm_Emails.create({ data: { team_id: a.id, user_id: owner.user.id, provider: 'google', message_id: suffix(), lead_id: lead.id,
        subject: 'SENSITIVE subject', body_text: 'SENSITIVE body', from_email: 'SENSITIVE@example.invalid', is_inbound: true, date: new Date() } });
    const direct = await db.directEmailAttempt.create({data:{key:suffix(),teamId:a.id,userId:owner.user.id,leadId:lead.id,recipientHash:'SENSITIVE',contentHash:'SENSITIVE',status:'SENT',messageId:'SENSITIVE_RECEIPT'}});
    const sms = await db.smsDispatchAttempt.create({data:{key:suffix(),teamId:a.id,userId:owner.user.id,leadId:lead.id,recipientHash:'SENSITIVE',contentHash:'SENSITIVE',status:'SENT',messageId:'SENSITIVE_RECEIPT'}});
    const voice = await db.voiceDispatchAttempt.create({data:{key:suffix(),teamId:a.id,userId:owner.user.id,leadId:lead.id,phoneHash:'SENSITIVE',bindingHash:'SENSITIVE',region:'us-east-1',instanceId:suffix(),contactId:suffix(),status:'STARTED'}});
    const receipt = await db.voiceProviderReceipt.create({data:{key:createHash('sha256').update(voice.region+':'+voice.instanceId+':'+voice.contactId).digest('hex'),teamId:a.id,attemptKey:voice.key}});
    const internal = await db.internalMessage.create({data:{team_id:a.id,sender_id:owner.user.id,subject:'SENSITIVE',body_text:'SENSITIVE',status:'SENT',sentAt:new Date()}});
    await db.internalMessageRecipient.create({data:{message_id:internal.id,recipient_id:peer.user.id}});
    const draft = await db.internalMessage.create({data:{team_id:a.id,sender_id:owner.user.id,subject:'SENSITIVE draft',status:'DRAFT'}});
    await db.internalMessageRecipient.create({data:{message_id:draft.id,recipient_id:peer.user.id}});
    const portal = await db.crm_Message_Portal.create({data:{team_id:a.id,portal_slug:'phase6-'+suffix(),portal_name:'SENSITIVE'}});
    const portalMessage = await db.crm_Portal_Message.create({data:{portal:portal.id,subject:'SENSITIVE',body_text:'SENSITIVE'}});
    const foreignPortal = await db.crm_Message_Portal.create({data:{team_id:b.id,portal_slug:'phase6-'+suffix()}});
    const foreignPortalMessage = await db.crm_Portal_Message.create({data:{portal:foreignPortal.id,subject:'SENSITIVE',body_text:'SENSITIVE'}});

    await expect(client(), path('MAILBOX_EMAIL',mailbox.id), 401);
    await expect(owner.req, path('INVALID',mailbox.id), 400);
    await expect(owner.req, path('MAILBOX_EMAIL','bad-id'), 400);
    await expect(owner.req, path('MAILBOX_EMAIL',mailbox.id)+'&team_id='+b.id, 400);
    await expect(owner.req, path('MAILBOX_EMAIL',mailbox.id)+'&id='+mailbox.id, 400);
    await view(owner.req,'MAILBOX_EMAIL',mailbox,'EMAIL','INBOUND','MAILBOX_STORED');
    await view(owner.req,'DIRECT_EMAIL_ATTEMPT',direct,'EMAIL','OUTBOUND','PROVIDER_ACCEPTED');
    await view(owner.req,'SMS_DISPATCH_ATTEMPT',sms,'SMS','OUTBOUND','PROVIDER_ACCEPTED');
    await view(owner.req,'VOICE_DISPATCH_ATTEMPT',voice,'VOICE','OUTBOUND','PROVIDER_ACCEPTED');
    await view(owner.req,'INTERNAL_MESSAGE',internal,'INTERNAL','OUTBOUND','INTERNAL_SENT');
    await view(peer.req,'INTERNAL_MESSAGE',internal,'INTERNAL','INBOUND','INTERNAL_SENT');
    await view(admin.req,'PORTAL_MESSAGE',portalMessage,'PORTAL','OUTBOUND','PORTAL_STORED');

    for (const [kind,row] of [['MAILBOX_EMAIL',mailbox],['DIRECT_EMAIL_ATTEMPT',direct],['SMS_DISPATCH_ATTEMPT',sms],['VOICE_DISPATCH_ATTEMPT',voice]]) {
        for (const actor of [peer,admin,foreign]) await expect(actor.req,path(kind,row.id),404);
    }
    await expect(admin.req,path('INTERNAL_MESSAGE',internal.id),404);
    await expect(foreign.req,path('INTERNAL_MESSAGE',internal.id),404);
    await expect(owner.req,path('INTERNAL_MESSAGE',draft.id),404);
    await expect(peer.req,path('INTERNAL_MESSAGE',draft.id),404);
    await expect(owner.req,path('PORTAL_MESSAGE',portalMessage.id),404);
    await expect(foreign.req,path('PORTAL_MESSAGE',portalMessage.id),404);
    await expect(admin.req,path('PORTAL_MESSAGE',foreignPortalMessage.id),404);
    const corruptBoard = await db.boards.create({data:{v:1,title:'Foreign project',description:'Synthetic',team_id:b.id,user:foreign.user.id}});
    await db.crm_Message_Portal.update({where:{id:portal.id},data:{project:corruptBoard.id}});
    await expect(admin.req,path('PORTAL_MESSAGE',portalMessage.id),404);
    await db.crm_Message_Portal.update({where:{id:portal.id},data:{project:null}});

    await db.voiceDispatchAttempt.update({where:{id:voice.id},data:{status:'ENDED'}});
    await view(owner.req,'VOICE_DISPATCH_ATTEMPT',voice,'VOICE','OUTBOUND','CALL_ENDED');
    await db.voiceProviderReceipt.delete({where:{id:receipt.id}});
    await view(owner.req,'VOICE_DISPATCH_ATTEMPT',voice,'VOICE','OUTBOUND','REVIEW_REQUIRED');
    await db.smsDispatchAttempt.update({where:{id:sms.id},data:{messageId:null}});
    await view(owner.req,'SMS_DISPATCH_ATTEMPT',sms,'SMS','OUTBOUND','REVIEW_REQUIRED');
    await db.directEmailAttempt.update({where:{id:direct.id},data:{status:'REVIEW_REQUIRED'}});
    await view(owner.req,'DIRECT_EMAIL_ATTEMPT',direct,'EMAIL','OUTBOUND','REVIEW_REQUIRED');

    await db.internalMessageRecipient.update({where:{message_id_recipient_id:{message_id:internal.id,recipient_id:peer.user.id}},data:{is_hidden:true,is_deleted:true}});
    await expect(peer.req,path('INTERNAL_MESSAGE',internal.id),404);
    await view(owner.req,'INTERNAL_MESSAGE',internal,'INTERNAL','OUTBOUND','INTERNAL_SENT');
    await db.internalMessage.update({where:{id:internal.id},data:{labels:['purged']}});
    await expect(owner.req,path('INTERNAL_MESSAGE',internal.id),404);
    await db.crm_Emails.update({where:{id:mailbox.id},data:{lead_id:foreignLead.id}});
    await expect(owner.req,path('MAILBOX_EMAIL',mailbox.id),404);
    await db.crm_Emails.update({where:{id:mailbox.id},data:{lead_id:lead.id}});
    await db.crm_Leads.update({where:{id:lead.id},data:{assigned_to:peer.user.id}});
    for(const [kind,row] of [['MAILBOX_EMAIL',mailbox],['DIRECT_EMAIL_ATTEMPT',direct],['SMS_DISPATCH_ATTEMPT',sms],['VOICE_DISPATCH_ATTEMPT',voice]]) await expect(owner.req,path(kind,row.id),404);
    await db.crm_Leads.update({where:{id:lead.id},data:{assigned_to:owner.user.id}});
    await db.crm_Emails.update({where:{id:mailbox.id},data:{date:new Date(Date.now()-366*24*60*60*1000)}});
    await expect(owner.req,path('MAILBOX_EMAIL',mailbox.id),404);
    await db.crm_Emails.update({where:{id:mailbox.id},data:{date:new Date()}});
    await view(owner.req,'MAILBOX_EMAIL',mailbox,'EMAIL','INBOUND','MAILBOX_STORED');
    await db.crm_Emails.delete({where:{id:mailbox.id}});
    await expect(owner.req,path('MAILBOX_EMAIL',mailbox.id),404);
    await db.users.update({where:{id:owner.user.id},data:{session_version:{increment:1}}});
    await expect(owner.req,path('SMS_DISPATCH_ATTEMPT',sms.id),401);
    console.log('Phase 6 channel source PASS: authenticated explicit metadata, tenant/owner/participant/manager ACL, provider receipt semantics, no payload duplication, source deletion and revoked access');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>db.$disconnect());
