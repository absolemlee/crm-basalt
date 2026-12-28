/** Raw client candidate data is not a verified lead or permission to assign/link records.
 * The legacy helper has no active call sites. Keep its compatible signature fail-closed
 * until a persisted candidate, pool membership and reviewed recipient provisioning contract exist.
 */
export async function ensureLeadAndAccountForCandidate(
    _candidate:{email:string;firstName?:string;lastName?:string;company?:string;jobTitle?:string;phone?:string},
    _userId:string,_teamId:string,_campaignId?:string,_poolId?:string
):Promise<{leadId:string;accountId:string;contactId:string}|null>{return null;}
