import {syncCrm,backupSheet,setupCrm} from './delivery.mjs';
const env=(n:string)=>Deno.env.get(n)||'';
const key=JSON.parse(env('SUPABASE_SECRET_KEYS')||'{}').default||env('SUPABASE_SERVICE_ROLE_KEY');
async function rpc(op:string,args:any={}){
  const r=await fetch(env('SUPABASE_URL')+'/rest/v1/rpc/losan_delivery_job',{method:'POST',headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({op,args}),signal:AbortSignal.timeout(12000)});
  if(!r.ok)throw Error('database_'+r.status);return r.json();
}
const safe=(v:unknown)=>String(v||'error').replace(/[^a-zA-Z0-9_]/g,'').slice(0,80);
function crmFor(access:string){return async(path:string,body?:any)=>{
  const r=await fetch('https://www.zohoapis.com/crm/v8/'+path,{method:body?'POST':'GET',headers:{Authorization:'Zoho-oauthtoken '+access,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(12000)});
  if(r.status===204)return {data:[]};
  const data=await r.json(),record=data.data?.[0]||data;
  if(!r.ok||record.status==='error')throw Error(safe(record.code||'zoho_'+r.status));return data;
};}
async function storeAuthorization(patch:any){
  const r=await fetch(env('SUPABASE_URL')+'/rest/v1/rpc/losan_update_zoho_authorization',{method:'POST',headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({patch}),signal:AbortSignal.timeout(12000)});
  if(!r.ok)throw Error('authorization_store_failed');
}
async function googleToken(sa:any){
  const encode=(data:Uint8Array)=>btoa(String.fromCharCode(...data)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
  const utf=new TextEncoder(),b64=(v:any)=>encode(utf.encode(JSON.stringify(v)));
  const now=Math.floor(Date.now()/1000),input=b64({alg:'RS256',typ:'JWT'})+'.'+b64({iss:sa.client_email,scope:'https://www.googleapis.com/auth/spreadsheets',aud:'https://oauth2.googleapis.com/token',iat:now,exp:now+3600});
  const pem=sa.private_key.replace(/-----[^-]+-----/g,'').replace(/\s/g,'');
  const signing=await crypto.subtle.importKey('pkcs8',Uint8Array.from(atob(pem),c=>c.charCodeAt(0)),{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);
  const signature=encode(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',signing,utf.encode(input))));
  const r=await fetch('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion:input+'.'+signature}),signal:AbortSignal.timeout(12000)});
  const j=await r.json();if(!r.ok||!j.access_token)throw Error('google_auth_failed');return j.access_token;
}
Deno.serve(async req=>{
  const reply=(status:string,code=200)=>new Response(JSON.stringify({status}),{status:code,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
  let job:any,channel='crm',run:any;
  try{
    if(req.method!=='POST'||!req.headers.get('x-worker')||!await rpc('verify',{key:req.headers.get('x-worker')}))return reply('unauthorized',401);
    run=await rpc('acquire');if(!run)return reply('busy');
    const config=await rpc('config');
    let input:any={};try{input=await req.json();}catch{}
    const mode=input.mode||'run';
    if(mode==='setup'||mode==='inspect'){
      if(!config?.client_id||!config?.client_secret||!(config.refresh_token||config.grant))return reply('credentials_missing',503);
      const tokenResponse=await fetch('https://accounts.zoho.com/oauth/v2/token',{method:'POST',body:new URLSearchParams({
        client_id:config.client_id,client_secret:config.client_secret,
        ...(config.refresh_token?{grant_type:'refresh_token',refresh_token:config.refresh_token}:{grant_type:'authorization_code',code:config.grant})
      }),signal:AbortSignal.timeout(12000)});
      const token=await tokenResponse.json();if(!tokenResponse.ok||!token.access_token)throw Error('zoho_auth_'+safe(token.error));
      const crm=crmFor(token.access_token);
      // Verify the tenant before persisting authorization or creating any fields.
      if(String((await crm('org')).org?.[0]?.zgid)!=='951376372')throw Error('organization_mismatch');
      if(!config.refresh_token){
        if(!token.refresh_token)throw Error('refresh_token_missing');
        await storeAuthorization({refresh_token:token.refresh_token,grant:null});
      }
      if(mode==='inspect'){
        if(!['Leads','Deals'].includes(input.module)||!/^\d{10,25}$/.test(input.id))return reply('invalid_record',400);
        const record=(await crm(input.module+'/'+input.id+'?fields=Owner,Pipeline,Stage,Losan_Submission_ID')).data?.[0];
        return new Response(JSON.stringify({id:record?.id,owner_id:record?.Owner?.id,pipeline:record?.Pipeline,stage:record?.Stage,submission_id:record?.Losan_Submission_ID}),{headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
      }
      const setup=await setupCrm(crm);
      await storeAuthorization({setup_verified:true,setup_record:setup});
      return reply(setup.owner_active?'authorized':'authorized_maria_inactive');
    }
    if(!config?.enabled)return reply('disabled');
    if(config.client_id&&config.client_secret&&config.refresh_token){
      job=await rpc('claim',{channel});
      if(job){
        const tokenResponse=await fetch('https://accounts.zoho.com/oauth/v2/token',{method:'POST',body:new URLSearchParams({grant_type:'refresh_token',client_id:config.client_id,client_secret:config.client_secret,refresh_token:config.refresh_token}),signal:AbortSignal.timeout(12000)});
        const token=await tokenResponse.json();if(!tokenResponse.ok||!token.access_token)throw Error('zoho_auth_failed');
        const crm=crmFor(token.access_token);
        const ids=await syncCrm(job,crm,(ids:any)=>rpc('progress',{id:job.id,lease:job.lease,...ids}));
        await rpc('done',{id:job.id,lease:job.lease,channel,...ids});job=null;
      }
    }
    if(config.google_service_account&&config.spreadsheet_id){
      channel='sheet';job=await rpc('claim',{channel});
      if(job){
        const access=await googleToken(config.google_service_account);
        const sheets=async(method:string,range:string,body?:any)=>{
          const url='https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(config.spreadsheet_id)+'/values/'+encodeURIComponent(range)+(method==='append'?':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS':method==='put'?'?valueInputOption=RAW':'');
          const r=await fetch(url,{method:method==='append'?'POST':method==='put'?'PUT':'GET',headers:{Authorization:'Bearer '+access,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(12000)});
          if(!r.ok)throw Error('google_sheets_'+r.status);return r.json();
        };
        const sheet_row=await backupSheet(job,sheets);
        await rpc('done',{id:job.id,lease:job.lease,channel,sheet_row});job=null;
      }
    }
    return reply('processed');
  }catch(e){
    const error=safe((e as Error).message);
    if(job)try{await rpc('failed',{id:job.id,lease:job.lease,channel,error});}catch{}
    return reply(error,502);
  }finally{if(run)try{await rpc('release',{lease:run});}catch{}}
});
