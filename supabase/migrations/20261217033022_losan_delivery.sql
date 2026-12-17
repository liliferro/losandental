create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;
create schema if not exists losan_private;
revoke all on schema losan_private from public,anon,authenticated;
create table losan_private.delivery_queue (
  id uuid primary key references public.leads(id),
  crm_ready timestamptz default now(), crm_lease uuid, crm_attempts int not null default 0,
  crm_issue text, lead_crm text, deal_crm text, synced timestamptz,
  sheet_ready timestamptz, sheet_lease uuid, sheet_attempts int not null default 0,
  sheet_issue text, sheet_synced timestamptz, sheet_row integer
);
alter table losan_private.delivery_queue enable row level security;
create table losan_private.worker_lock (id boolean primary key default true check(id), lease uuid, until_at timestamptz);
insert into losan_private.worker_lock(id) values(true);
alter table losan_private.worker_lock enable row level security;
grant usage on schema losan_private to service_role;
grant select,update on losan_private.delivery_queue,losan_private.worker_lock to service_role;
grant select on vault.decrypted_secrets to service_role;

do $$ begin
  if not exists(select 1 from vault.secrets where name='losan_worker') then
    perform vault.create_secret(replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-',''),'losan_worker');
  end if;
  if not exists(select 1 from vault.secrets where name='losan_delivery_config') then
    perform vault.create_secret('{"enabled":false,"spreadsheet_id":"1ZK59E9E42L5e3C0N23DwCggMo9hhxrPWtr37HeEKqAA"}','losan_delivery_config');
  end if;
end $$;

-- The public submit function cannot write private queue tables; its trigger has this
-- narrowly scoped privilege, with no SQL/HTTP derived from visitor input.
create function losan_private.enqueue() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.payload#>>'{contacto,consentimiento}'='true' then
    insert into losan_private.delivery_queue(id) values(new.id) on conflict do nothing;
  end if;
  return new;
end $$;
revoke all on function losan_private.enqueue() from public,anon,authenticated;
create trigger losan_delivery_enqueue after insert on public.leads for each row execute function losan_private.enqueue();

create function public.losan_delivery_job(op text,args jsonb default '{}') returns jsonb
language plpgsql security invoker set search_path='' as $$
declare item uuid; ticket uuid; result jsonb; channel text:=args->>'channel';
begin
  if op='verify' then
    return to_jsonb(exists(select 1 from vault.decrypted_secrets where name='losan_worker' and decrypted_secret=args->>'key'));
  elsif op='config' then
    return (select decrypted_secret::jsonb from vault.decrypted_secrets where name='losan_delivery_config');
  elsif op='acquire' then
    ticket:=gen_random_uuid();
    update losan_private.worker_lock set lease=ticket,until_at=now()+interval '5 minutes' where id and (until_at is null or until_at<now());
    if found then return to_jsonb(ticket); end if; return null;
  elsif op='release' then
    update losan_private.worker_lock set lease=null,until_at=null where lease=(args->>'lease')::uuid;
    return 'true';
  elsif op='claim' then
    if channel='crm' then
      select id into item from losan_private.delivery_queue where crm_ready<=now() and synced is null order by crm_ready,id limit 1 for update skip locked;
      if item is null then return null; end if;
      ticket:=gen_random_uuid();
      update losan_private.delivery_queue set crm_ready=now()+interval '10 minutes',crm_lease=ticket,crm_attempts=crm_attempts+1 where id=item;
    elsif channel='sheet' then
      select id into item from losan_private.delivery_queue where synced is not null and sheet_synced is null and sheet_ready<=now() order by sheet_ready,id limit 1 for update skip locked;
      if item is null then return null; end if;
      ticket:=gen_random_uuid();
      update losan_private.delivery_queue set sheet_ready=now()+interval '10 minutes',sheet_lease=ticket,sheet_attempts=sheet_attempts+1 where id=item;
    else raise exception 'invalid_channel'; end if;
    select to_jsonb(l)||jsonb_build_object('lease',ticket,'lead_crm',q.lead_crm,'deal_crm',q.deal_crm,'synced',q.synced) into result
    from public.leads l join losan_private.delivery_queue q on q.id=l.id where l.id=item;
    return result;
  elsif op='progress' then
    update losan_private.delivery_queue set lead_crm=coalesce(args->>'lead_crm',lead_crm),deal_crm=coalesce(args->>'deal_crm',deal_crm)
    where id=(args->>'id')::uuid and crm_lease=(args->>'lease')::uuid;
    if not found then raise exception 'lease_lost'; end if; return 'true';
  elsif op='done' then
    if channel='crm' then
      if args->>'lead_crm' is null or args->>'deal_crm' is null then raise exception 'missing_crm_ids'; end if;
      update losan_private.delivery_queue set lead_crm=args->>'lead_crm',deal_crm=args->>'deal_crm',synced=now(),crm_ready=null,crm_issue=null,sheet_ready=now()
      where id=(args->>'id')::uuid and crm_lease=(args->>'lease')::uuid;
    elsif channel='sheet' then
      update losan_private.delivery_queue set sheet_synced=now(),sheet_ready=null,sheet_issue=null,sheet_row=(args->>'sheet_row')::integer
      where id=(args->>'id')::uuid and sheet_lease=(args->>'lease')::uuid;
    else raise exception 'invalid_channel'; end if;
    if not found then raise exception 'lease_lost'; end if; return 'true';
  elsif op='failed' then
    if channel='crm' then
      update losan_private.delivery_queue set crm_issue=left(args->>'error',80),crm_ready=now()+make_interval(mins=>least(120,crm_attempts*crm_attempts))
      where id=(args->>'id')::uuid and crm_lease=(args->>'lease')::uuid;
    elsif channel='sheet' then
      update losan_private.delivery_queue set sheet_issue=left(args->>'error',80),sheet_ready=now()+make_interval(mins=>least(120,sheet_attempts*sheet_attempts))
      where id=(args->>'id')::uuid and sheet_lease=(args->>'lease')::uuid;
    else raise exception 'invalid_channel'; end if;
    return 'true';
  end if;
  raise exception 'invalid_operation';
end $$;
revoke all on function public.losan_delivery_job(text,jsonb) from public,anon,authenticated;
grant execute on function public.losan_delivery_job(text,jsonb) to service_role;

create function losan_private.tick() returns void language plpgsql security definer set search_path='' as $$
declare config jsonb;
begin
  select decrypted_secret::jsonb into config from vault.decrypted_secrets where name='losan_delivery_config';
  if config->>'enabled'='true' and exists(select 1 from losan_private.delivery_queue where
    (crm_ready<=now() and synced is null and config->>'refresh_token' is not null) or
    (sheet_ready<=now() and sheet_synced is null and synced is not null and config->'google_service_account' is not null)) then
    perform net.http_post(url:='https://vnxwixupvydxqpncmabe.supabase.co/functions/v1/losan-delivery',
      headers:=jsonb_build_object('Content-Type','application/json','x-worker',(select decrypted_secret from vault.decrypted_secrets where name='losan_worker')),
      body:='{}'::jsonb,timeout_milliseconds:=55000);
  end if;
end $$;
revoke all on function losan_private.tick() from public,anon,authenticated;
select cron.schedule('losan-delivery','* * * * *','select losan_private.tick()');
