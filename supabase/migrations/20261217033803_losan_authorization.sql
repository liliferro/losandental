-- Only the server can persist OAuth results in the existing encrypted config.
create function public.losan_update_zoho_authorization(patch jsonb) returns boolean
language plpgsql security invoker set search_path='' as $$
declare config_id uuid; current_config jsonb;
begin
  if jsonb_typeof(patch)<>'object' or exists(select 1 from jsonb_object_keys(patch) k where k not in ('refresh_token','grant','setup_verified','setup_record')) then
    raise exception 'invalid_authorization_patch';
  end if;
  select id,decrypted_secret::jsonb into config_id,current_config
  from vault.decrypted_secrets where name='losan_delivery_config';
  if config_id is null then raise exception 'configuration_missing'; end if;
  perform vault.update_secret(config_id,(current_config||patch)::text);
  return true;
end $$;
revoke all on function public.losan_update_zoho_authorization(jsonb) from public,anon,authenticated;
grant execute on function public.losan_update_zoho_authorization(jsonb) to service_role;
