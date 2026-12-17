import test from 'node:test';
import assert from 'node:assert/strict';
import {syncCrm,backupSheet,setupCrm,HEADERS,FIELD,ORG,PIPELINE,OWNER_EMAIL,summarize} from '../supabase/functions/losan-delivery/delivery.mjs';
const sample=()=>({id:'22222222-2222-4222-8222-222222222222',lead_id:'test-losan-20261216',nombre:'PRUEBA LOSAN',email:'test@example.com',telefono:'+12025550147',created_at:'2026-12-17T03:30:00Z',payload:{contacto:{consentimiento:true,whatsapp:true},mapa_dental:{faltantes:[3,4]},salud:{},viaje:{},metas:{}}});
function fakeCrm({org=ORG,active=true,failDeal=false,duplicate=false,wrongOwner=false,missingField=false}={}){
  const records=new Map(),created=[];
  const crm=async(path,body)=>{
    if(path==='org')return {org:[{zgid:org}]};
    if(path.startsWith('users?'))return {users:[{id:'maria-id',email:OWNER_EMAIL,status:active?'active':'inactive'}]};
    if(path.startsWith('settings/fields?'))return {fields:missingField?[]:[{api_name:FIELD,unique:{case_sensitive:false}}]};
    const mod=path.split('/')[0];
    if(body){
      if(mod==='Deals'&&failDeal)throw Error('service_unavailable');
      const id=mod==='Leads'?'lead-1':'deal-1';
      const row={...body.data[0],id,Pipeline:{id:PIPELINE}};records.set(id,row);
      if(duplicate)throw Error('DUPLICATE_DATA');
      created.push(mod);return {data:[{code:'SUCCESS',details:{id}}]};
    }
    if(path.includes('/search?'))return {data:[records.get(mod==='Leads'?'lead-1':'deal-1')]};
    const id=path.split('/')[1].split('?')[0];
    const row=records.get(id)||{id,[FIELD]:'losan-test-losan-20261216',Owner:{id:'maria-id'},Pipeline:{id:PIPELINE},Stage:'Consideración'};
    return {data:[{...row,Owner:{id:wrongOwner?'someone-else':'maria-id'}}]};
  };return {crm,created};
}
test('creates one lead and one deal, explicitly assigned to Maria and pinned pipeline',async()=>{
  const f=fakeCrm(),progress=[];
  const ids=await syncCrm(sample(),f.crm,async p=>progress.push(p));
  assert.deepEqual(ids,{lead_crm:'lead-1',deal_crm:'deal-1'});
  assert.deepEqual(f.created,['Leads','Deals']);assert.equal(progress[0].lead_crm,'lead-1');
});
test('wrong organization and inactive Maria prevent creation',async()=>{
  for(const opts of [{org:'another-org'},{active:false}]){
    const f=fakeCrm(opts);await assert.rejects(syncCrm(sample(),f.crm,async()=>{}));assert.equal(f.created.length,0);
  }
});
test('persists the lead ID before a deal outage and reuses it on retry',async()=>{
  const f=fakeCrm({failDeal:true}),job=sample();
  await assert.rejects(syncCrm(job,f.crm,async p=>Object.assign(job,p)),/service_unavailable/);
  assert.equal(job.lead_crm,'lead-1');
  const retry=fakeCrm();await syncCrm(job,retry.crm,async()=>{});assert.deepEqual(retry.created,['Deals']);
});
test('only unique matching submission resolves duplicates; owner is verified',async()=>{
  const f=fakeCrm({duplicate:true});assert.equal((await syncCrm(sample(),f.crm,async()=>{})).deal_crm,'deal-1');
  const wrong=fakeCrm({wrongOwner:true});await assert.rejects(syncCrm(sample(),wrong.crm,async()=>{}),/owner_mismatch/);
  const missing=fakeCrm({missingField:true});await assert.rejects(syncCrm(sample(),missing.crm,async()=>{}),/unique_field_missing/);
});
test('commercial summary reports declared data and does not invent an eligibility decision',()=>{
  const result=summarize(sample());assert.match(result,/Dientes faltantes: 3, 4/);assert.match(result,/requiere valoración profesional/);
  assert.doesNotMatch(result,/undefined|NaN/);
});
function fakeSheet(){
  const rows=[],writes=[];
  const sheets=async(method,range,body)=>{
    if(range.endsWith('A1:R1'))return {values:[HEADERS]};
    if(range.endsWith('A2:A'))return {values:rows.map(r=>[r[0]])};
    if(method==='append'){rows.push(body.values[0]);writes.push(rows.length-1);return {updates:{updatedRange:"'Landing Smile'!A"+(rows.length+1)+':R'+(rows.length+1)}};}
    const n=Number(range.match(/!A(\d+):/)[1])-2;
    if(method==='put'){rows[n]=body.values[0];writes.push(n);return {};}
    return {values:[rows[n]]};
  };return {sheets,rows,writes};
}
test('Sheets failure/retry updates the existing ID and preserves long CRM IDs as strings',async()=>{
  const f=fakeSheet(),job={...sample(),lead_crm:'7738629000000000001',deal_crm:'7738629000000000002',synced:'2026-12-17T03:31:00Z'};
  assert.equal(await backupSheet(job,f.sheets),2);assert.equal(await backupSheet(job,f.sheets),2);
  assert.equal(f.rows.length,1);assert.equal(f.rows[0][8],job.lead_crm);assert.deepEqual(f.writes,[0,0]);
});
test('Sheets is never written before CRM confirmation or with changed headers',async()=>{
  const f=fakeSheet();await assert.rejects(backupSheet(sample(),f.sheets),/crm_not_confirmed/);assert.equal(f.writes.length,0);
  const job={...sample(),lead_crm:'l',deal_crm:'d',synced:'now'};
  await assert.rejects(backupSheet(job,async()=>({values:[['Other data']]})),/sheet_headers_changed/);
});
test('an append timeout retries by submission ID without adding a second row',async()=>{
  const f=fakeSheet(),job={...sample(),lead_crm:'lead-id',deal_crm:'deal-id',synced:'2026-12-17T03:31:00Z'};
  await assert.rejects(backupSheet(job,async(...args)=>{const result=await f.sheets(...args);if(args[0]==='append')throw Error('network_timeout');return result;}),/network_timeout/);
  assert.equal(await backupSheet(job,f.sheets),2);assert.equal(f.rows.length,1);
});
test('setup validates the tenant before creating fields and can safely be repeated',async()=>{
  const wrong=fakeCrm({org:'other'});await assert.rejects(setupCrm(wrong.crm),/organization_mismatch/);
  const f=fakeCrm();const setup=await setupCrm(f.crm);assert.equal(setup.organization,ORG);assert.equal(setup.owner_id,'maria-id');
  assert.equal((await setupCrm(f.crm)).owner_active,true);assert.equal(f.created.length,0);
});
test('the live CRM pipeline string is accepted and another pipeline is rejected',async()=>{
  for(const pipeline of ['Ventas All on X','Other pipeline']){
    const f=fakeCrm();
    const crm=async(...args)=>{const r=await f.crm(...args);if(args[0].startsWith('Deals/')&&!args[0].includes('/search?'))r.data[0].Pipeline=pipeline;return r;};
    if(pipeline==='Ventas All on X')assert.equal((await syncCrm(sample(),crm,async()=>{})).deal_crm,'deal-1');
    else await assert.rejects(syncCrm(sample(),crm,async()=>{}),/pipeline_or_stage_mismatch/);
  }
});
