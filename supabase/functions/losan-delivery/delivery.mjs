export const ORG = '951376372';
export const PIPELINE = '7738629000000708118';
export const OWNER_EMAIL = 'mariabarrera@odcsanantonio.com';
export const FIELD = 'Losan_Submission_ID';
export const HEADERS = ['ID landing','Fecha registro UTC','Nombre','Correo','Teléfono','Idioma','Origen','Resumen comercial','ID lead Zoho','ID oportunidad Zoho','Responsable','Pipeline','Etapa inicial','UTM source','UTM medium','UTM campaign','Confirmado en Zoho UTC','Respaldo UTC'];

export async function setupCrm(crm) {
  if(String((await crm('org')).org?.[0]?.zgid)!==ORG)throw Error('organization_mismatch');
  const users=(await crm('users?type=AllUsers')).users||[];
  const owners=users.filter(u=>String(u.email).toLowerCase()===OWNER_EMAIL);
  if(owners.length!==1)throw Error('maria_not_found');
  for(const mod of ['Leads','Deals']) {
    let fields=(await crm('settings/fields?module='+mod)).fields||[];
    if(!fields.some(f=>f.api_name===FIELD)){
      const created=await crm('settings/fields?module='+mod,{fields:[{
        field_label:'Losan Submission ID',data_type:'text',length:100,
        unique:{case_sensitive:false},filterable:true
      }]});
      if(created.fields?.[0]?.code!=='SUCCESS')throw Error(mod+'_field_creation_failed');
      fields=(await crm('settings/fields?module='+mod)).fields||[];
    }
    if(!fields.find(f=>f.api_name===FIELD)?.unique)throw Error(mod+'_unique_field_missing');
  }
  return {organization:ORG,owner_id:owners[0].id,owner_active:owners[0].status==='active',owner_confirmed:owners[0].confirm===true,field:FIELD};
}

export function summarize(job) {
  const p=job.payload||{}, map=p.mapa_dental||{}, health=p.salud||{}, travel=p.viaje||{}, goals=p.metas||{};
  const list=v=>Array.isArray(v)?v.join(', '):String(v??'No indicado');
  return [
    'Losan Dental | Smile Path', `Registro: ${job.lead_id}`, `Fecha UTC: ${job.created_at}`,
    `Nombre: ${job.nombre||''}`, `Teléfono: ${job.telefono||''}`, `Correo: ${job.email||''}`,
    `Idioma: ${job.idioma||''}`, `Tiene WhatsApp: ${p.contacto?.whatsapp===true?'Sí':'No'}`,
    `Solución orientativa: ${job.solucion_familia||'Pendiente de valoración'}`,
    `Arcada superior: ${p.solucion_probable?.superior?.detalle||'No indicado'}`,
    `Arcada inferior: ${p.solucion_probable?.inferior?.detalle||'No indicado'}`,
    `Dientes faltantes: ${list(map.faltantes)}`, `Dientes dañados: ${list(map['dañados'])}`,
    `Uso actual: ${list(map.uso_actual)}`, `Impacto: ${list(map.impacto_principal)}`,
    `Edad declarada: ${health.edad??'No indicada'}`, `Tabaco: ${health.tabaco??'No indicado'}`,
    `Condiciones declaradas: ${list(health.condiciones)}`, `Alertas: ${list(health.alertas)}`,
    `Revisión médica pendiente: ${job.requiere_revision_medica===true?'Sí':'No'}`,
    `Viaje desde: ${travel.desde??'No indicado'}`, `Estancia: ${travel.dias_estancia??'No indicada'}`,
    `Prioridades: ${list(goals.prioridades)}`, `Inicio deseado: ${goals.inicio??'No indicado'}`,
    `Preferencia de pago: ${goals.pago??'No indicada'}`, `Intención: ${job.intencion||'No indicada'}`,
    'Respuestas declaradas por el paciente. La solución es orientativa y requiere valoración profesional.'
  ].join('\n').slice(0,16000);
}

export async function syncCrm(job, crm, progress) {
  const org=await crm('org');
  if(String(org.org?.[0]?.zgid)!==ORG)throw Error('organization_mismatch');
  const users=(await crm('users?type=AllUsers')).users||[];
  const owners=users.filter(u=>String(u.email).toLowerCase()===OWNER_EMAIL);
  if(owners.length!==1||owners[0].status!=='active')throw Error('maria_not_active');
  const owner=owners[0].id, external='losan-'+job.lead_id;
  const description=summarize(job);
  const result={lead_crm:job.lead_crm||null,deal_crm:job.deal_crm||null};
  for(const [mod,key] of [['Leads','lead_crm'],['Deals','deal_crm']]) {
    if(!result[key]) {
      const fields=await crm('settings/fields?module='+mod);
      const field=fields.fields?.find(f=>f.api_name===FIELD);
      if(!field?.unique)throw Error(mod+'_unique_field_missing');
      let row;
      try {
        const values={Owner:{id:owner},[FIELD]:external,Description:description,...(mod==='Leads'?{
          Last_Name:(job.nombre||'Prospecto Losan').slice(0,80),Email:job.email||undefined,Phone:job.telefono||undefined,Lead_Source:'Web'
        }:{Deal_Name:('Losan Smile Path | '+(job.nombre||job.lead_id)).slice(0,120),Pipeline:'Ventas All on X',Stage:'Consideración',Lead_Source:'Web'})};
        row=(await crm(mod,{data:[values],trigger:[]})).data?.[0];
        if(row?.code!=='SUCCESS'||!row.details?.id)throw Error(mod+'_insert_failed');
        result[key]=row.details.id;
      }catch(e){
        // Only the dedicated unique submission field is allowed to resolve a duplicate.
        if(!String(e.message).includes('DUPLICATE_DATA'))throw e;
        const found=await crm(mod+'/search?criteria='+encodeURIComponent('('+FIELD+':equals:'+external+')'));
        if(found?.data?.length!==1||found.data[0][FIELD]!==external)throw Error(mod+'_duplicate_review');
        result[key]=found.data[0].id;
      }
      // Persist each remote ID immediately so a later failure resumes the existing record.
      await progress({...result});
    }
    const read=(await crm(mod+'/'+result[key]+'?fields='+FIELD+',Owner'+(mod==='Deals'?',Pipeline,Stage':''))).data?.[0];
    if(read?.[FIELD]!==external||read?.Owner?.id!==owner)throw Error(mod+'_identity_or_owner_mismatch');
    const pipelineMatches=typeof read?.Pipeline==='string'?read.Pipeline==='Ventas All on X':read?.Pipeline?.id===PIPELINE;
    if(mod==='Deals'&&(!pipelineMatches||read.Stage!=='Consideración'))throw Error('Deals_pipeline_or_stage_mismatch');
  }
  return result;
}

export function sheetRow(job, now=new Date().toISOString()) {
  return [job.lead_id,job.created_at,job.nombre||'',job.email||'',job.telefono||'',job.idioma||'',
    'Losan Smile Path',summarize(job),job.lead_crm,job.deal_crm,OWNER_EMAIL,'Ventas All on X','Consideración',
    job.utm_source||'',job.utm_medium||'',job.utm_campaign||'',job.synced,now];
}

export async function backupSheet(job, sheets) {
  if(!job.lead_crm||!job.deal_crm||!job.synced)throw Error('crm_not_confirmed');
  const header=(await sheets('get',"'Landing Smile'!A1:R1")).values?.[0];
  if(JSON.stringify(header)!==JSON.stringify(HEADERS))throw Error('sheet_headers_changed');
  const rows=(await sheets('get',"'Landing Smile'!A2:A")).values||[];
  const matches=rows.map((r,i)=>r[0]===job.lead_id?i+2:null).filter(Boolean);
  if(matches.length>1)throw Error('sheet_duplicate_id');
  let row=matches[0];
  // RAW mode keeps visitor input literal and preserves long IDs and phone numbers.
  let range;
  if(row){
    range="'Landing Smile'!A"+row+':R'+row;
    await sheets('put',range,{values:[sheetRow(job)],majorDimension:'ROWS'});
  }else{
    const written=await sheets('append',"'Landing Smile'!A:R",{values:[sheetRow(job)],majorDimension:'ROWS'});
    range=written.updates?.updatedRange;
    const match=typeof range==='string'&&range.match(/^'Landing Smile'!A(\d+):R\d+$/);
    if(!match)throw Error('sheet_append_unconfirmed');
    row=Number(match[1]);
  }
  const saved=(await sheets('get',range)).values?.[0];
  if(saved?.[0]!==job.lead_id||saved?.[8]!==job.lead_crm||saved?.[9]!==job.deal_crm)throw Error('sheet_readback_failed');
  return row;
}
