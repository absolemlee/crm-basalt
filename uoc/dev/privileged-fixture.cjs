// Synthetic test-only enrollment for privileged fixtures; login must prove real TOTP.
const otp=require('otplib');
const opts={createCrypto:()=>new otp.NobleCryptoPlugin(),createBase32:()=>new otp.ScureBase32Plugin()};
function enrolled(role,legacy=false){
 if(!legacy&&!['ADMIN','SUPER_ADMIN','OWNER','PLATFORM_ADMIN'].includes(role))return {};
 return {mfaEnabled:true,mfaMethod:'TOTP',mfaSecret:otp.generateSecret({...opts,length:20}),...(legacy?{is_admin:true}:{})};
}
async function mfaCode(user){return user.mfaSecret?await otp.generate({...opts,secret:user.mfaSecret}):'';}
module.exports={enrolled,mfaCode};
