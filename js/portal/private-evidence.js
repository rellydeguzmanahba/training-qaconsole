// Private attendance evidence: never make the bucket public or expose service keys.
const allowed=new Set(['image/jpeg','image/png','image/webp']);
const typeFor=path=>/\.png$/i.test(path)?'image/png':/\.webp$/i.test(path)?'image/webp':'image/jpeg';
function describe(error){
 const code=String(error?.statusCode||error?.status||error?.code||'');
 const message=String(error?.message||'');
 if(code==='404'||/not found|does not exist/i.test(message))return 'The photo file was not found in Storage.';
 if(['401','403'].includes(code)||/permission|unauthori[sz]ed|access denied|row.level.security/i.test(message))return 'The reviewer cannot access this private photo. Sign in again as TDO or ask the administrator to check Storage permissions.';
 if(code==='429')return 'Storage is rate limited. Wait briefly and retry.';
 return 'The private photo could not be retrieved. Refresh and retry, or ask your administrator to check Storage.';
}
export async function loadPrivateEvidence(sb,path){
 const bucket=sb.storage.from('training-attendance');
 let downloadError;
 try{
   const {data,error}=await bucket.download(path,{}, {cache:'no-store'});
   if(!error&&data instanceof Blob&&data.size>0){
    const blob=allowed.has(data.type)?data:new Blob([data],{type:typeFor(path)});
    return {blob};
   }
   downloadError=error||new Error('Empty photo file');
 }catch(e){downloadError=e;}
 try{
   const {data,error}=await bucket.createSignedUrl(path,600);
   if(!error&&data?.signedUrl)return {signedUrl:data.signedUrl};
   return {error:describe(error||downloadError)};
 }catch(e){return {error:describe(downloadError||e)};}
}
