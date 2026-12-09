-- 个人 agent 的连接 · 第五期「做」第三批：房源 (2026-12-08)
--
-- 用户：「这个可以加一个muse等个人agent的mcp，需要muse等可以直接连接stayloop」
--   → 两项声明在哪里确认？「可以在muse的确认单上确认，然后自动完成在stayloop上的工作」
--
-- Two more things a connected agent can do for the account, each after a confirmation sheet:
--   publish_listing_for_client   a registered agent lists a landlord client's home (代客发布): the
--                                sheet carries the two statements word for word; confirming it is
--                                the agent making them. The declaration and the listing are then
--                                written in one transaction, as the account, under the same guards
--                                as the publish page (20261208_represented_listings.sql).
--   set_listing_on_shelf         take one of the account's own listings off the market, or put it back
-- They need a scope of their own (stayloop.act.3): a connection approved before today does not get
-- them until its owner connects again and agrees to the page that lists them.
--
-- And one read: the account's own listings with what the public is told about each, and the landlord
-- clients in a registered agent's own book. Run as the account, under row-level security, like every
-- other read of agent_link_run.
--
-- agent_link_run and agent_link_act are long and decide what a connection may reach, so they are
-- edited in place at anchors (each must be found exactly once) rather than retyped.

-- ── the sheet table: two more actions ───────────────────────────────────────────────────────────
alter table public.agent_link_confirmations drop constraint if exists agent_link_confirmations_action_check;
alter table public.agent_link_confirmations add constraint agent_link_confirmations_action_check
  check (action in ('send_message', 'report_repair', 'record_rent_payment', 'send_rent_reminder',
                    'dispatch_repair', 'approve_repair_quote', 'accept_repair_completion', 'confirm_rent_record',
                    'publish_listing_for_client', 'set_listing_on_shelf'));

-- ── agent_link_run: the account's listings and a registered agent's landlord clients ────────────
do $do$
declare
  d text := pg_get_functiondef('public.agent_link_run(uuid, text, jsonb)'::regprocedure);
  n text := d;
  a_pending constant text := E'    when ''pending'' then\n';
  branches constant text := $new$    when 'listings' then
      -- The account's own listings — its own homes and the ones it lists for a landlord client —
      -- with what the public is told about each, and (for a registered agent) the landlord clients
      -- in its own book with the reason, if any, a home cannot be published for each today.
      select jsonb_build_object(
        'open', public.agent_listings_open(),
        'registration', (select to_jsonb(ap) from (
          select p.legal_name, p.category, p.brokerage_name, p.reco_number, p.status, p.expires_at
          from public.agent_profiles p where p.auth_id = (select auth.uid())) ap),
        'landlord_id', (select ld.id from public.landlords ld where ld.auth_id = (select auth.uid()) order by ld.created_at limit 1),
        'listings', coalesce((select jsonb_agg(to_jsonb(ls)) from (
          select l.id, l.slug, l.address, l.unit, l.city, l.province, l.monthly_rent, l.bedrooms, l.bathrooms,
                 l.available_date, l.is_active, l.status, l.verification_status, l.source, l.is_test, l.created_at,
                 case when jsonb_typeof(l.images) = 'array' then jsonb_array_length(l.images) else 0 end as photos,
                 l.listed_by,
                 (select jsonb_build_object('client_id', lr.client_id, 'client_name', lr.client_name,
                           'agreement_expires_at', lr.agreement_expires_at, 'problem', public.representation_problem(lr.id))
                    from public.listing_representations lr where lr.id = l.representation_id) as representation
          from public.listings l
          where l.landlord_id in (select ld.id from public.landlords ld where ld.auth_id = (select auth.uid()))
          order by l.created_at desc limit 300) ls), '[]'::jsonb),
        'clients', coalesce((select jsonb_agg(to_jsonb(cs)) from (
          select ac.id, ac.name, ac.representation_agreement_at, ac.representation_agreement_expires_at,
                 public.representation_problem_for((select auth.uid()), ac.id) as problem
          from public.agent_clients ac
          where ac.agent_auth_id = (select auth.uid()) and ac.client_role = 'landlord'
          order by ac.name limit 200) cs), '[]'::jsonb))
      into r;

$new$;
begin
  if position('when ''listings'' then' in d) > 0 then
    raise notice 'agent_link_run already has the listings branch';
    return;
  end if;
  if (length(n) - length(replace(n, a_pending, ''))) / length(a_pending) <> 1 then raise exception 'anchor a_pending not found exactly once'; end if;
  n := replace(n, a_pending, branches || a_pending);
  execute n;
end
$do$;
revoke execute on function public.agent_link_run(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.agent_link_run(uuid, text, jsonb) to service_role;

-- ── agent_link_act: the third batch needs its own scope; the two writes ─────────────────────────
do $do$
declare
  d text := pg_get_functiondef('public.agent_link_act(uuid, uuid, text, jsonb)'::regprocedure);
  n text := d;
  a_decl constant text := E'  v_pay public.rent_payments%rowtype;\n';
  a_scope2 constant text := E'       and not (''stayloop.act.2'' = any (coalesce(v_link.scopes, ''{}''::text[]))) then\n      raise exception ''insufficient scope'' using errcode = ''42501'';\n    end if;\n';
  a_rent_check constant text := E'    when ''rent_check'' then\n';
  scope_check constant text := $new$    -- The third batch (listings) was offered later still, under a scope of its own, the same way.
    if v_sheet.action in ('publish_listing_for_client', 'set_listing_on_shelf')
       and not ('stayloop.act.3' = any (coalesce(v_link.scopes, '{}'::text[]))) then
      raise exception 'insufficient scope' using errcode = '42501';
    end if;
$new$;
  branches constant text := $new$    when 'listing_publish' then
      -- 代客发布 through a connection. The agent's declaration and the listing, as the account: the
      -- same two inserts the publish page makes, so guard_listing_representation_row decides whether
      -- the declaration may stand (registration, client, agreement dates, the switch) and writes its
      -- snapshots, guard_listing_representation derives what the public is told, and the insert
      -- guard sends the listing to review. No photo can come through here: the row is created
      -- without any, and no public surface shows a listing without photos.
      if not ('stayloop.act.3' = any (coalesce(v_link.scopes, '{}'::text[]))) then
        raise exception 'insufficient scope' using errcode = '42501';
      end if;
      select ld.id into v_landlord from public.landlords ld where ld.auth_id = (select auth.uid()) order by ld.created_at limit 1;
      if v_landlord is null then
        -- publishing is one of the moments an account gets its landlord record (the page does the same)
        select (public.claim_landlord()).id into v_landlord;
        v_claimed := v_landlord is not null;
      end if;
      if v_landlord is null then
        raise exception 'no_landlord_record' using errcode = '42501';
      end if;
      v_rep := gen_random_uuid();
      insert into public.listing_representations (id, client_id, address, unit, agreement_confirmed, owner_consent_confirmed, basis_version)
      values (v_rep, nullif(p_args ->> 'client_id', '')::uuid,
              left(btrim(coalesce(p_args ->> 'address', '')), 300),
              nullif(left(btrim(coalesce(p_args ->> 'unit', '')), 40), ''),
              true, true, p_args ->> 'basis_version');
      v_listing := gen_random_uuid();
      insert into public.listings (id, landlord_id, address, unit, city, province, postal_code, monthly_rent, bedrooms, bathrooms,
                                   property_type, sqft, available_date, title, description, images, slug, is_active, representation_id)
      values (v_listing, v_landlord,
              left(btrim(coalesce(p_args ->> 'address', '')), 300),
              nullif(left(btrim(coalesce(p_args ->> 'unit', '')), 40), ''),
              nullif(p_args ->> 'city', ''), coalesce(nullif(p_args ->> 'province', ''), 'ON'), nullif(p_args ->> 'postal_code', ''),
              (p_args ->> 'monthly_rent')::int, nullif(p_args ->> 'bedrooms', '')::int, nullif(p_args ->> 'bathrooms', '')::numeric,
              coalesce(nullif(p_args ->> 'property_type', ''), 'condo'), nullif(p_args ->> 'sqft', '')::int,
              nullif(p_args ->> 'available_date', '')::date, nullif(p_args ->> 'title', ''), nullif(p_args ->> 'description', ''),
              '[]'::jsonb, p_args ->> 'slug', true, v_rep);
      select jsonb_build_object('listing_id', l.id, 'slug', l.slug, 'is_active', l.is_active,
                                'verification_status', l.verification_status, 'listed_by', l.listed_by,
                                'claimed_landlord', v_claimed)
        into r from public.listings l where l.id = v_listing;

    when 'listing_shelf' then
      -- Off the market, or back on it: the write the listings page makes, on one of the account's
      -- own listings. Putting a represented listing back is checked by its guard (registration,
      -- agreement), and a listing whose facts changed goes back to review by the trust guard.
      if not ('stayloop.act.3' = any (coalesce(v_link.scopes, '{}'::text[]))) then
        raise exception 'insufficient scope' using errcode = '42501';
      end if;
      if coalesce((p_args ->> 'on_shelf')::boolean, false) then
        update public.listings l set is_active = true, published_at = now()
         where l.id = nullif(p_args ->> 'listing_id', '')::uuid
           and l.landlord_id in (select ld.id from public.landlords ld where ld.auth_id = (select auth.uid()))
           and coalesce(l.status, '') <> 'archived'
        returning jsonb_build_object('listing_id', l.id, 'is_active', l.is_active, 'verification_status', l.verification_status) into r;
      else
        update public.listings l set is_active = false
         where l.id = nullif(p_args ->> 'listing_id', '')::uuid
           and l.landlord_id in (select ld.id from public.landlords ld where ld.auth_id = (select auth.uid()))
           and coalesce(l.status, '') <> 'archived'
        returning jsonb_build_object('listing_id', l.id, 'is_active', l.is_active, 'verification_status', l.verification_status) into r;
      end if;

$new$;
begin
  if position('when ''listing_publish'' then' in d) > 0 then
    raise notice 'agent_link_act already has the listing branches';
    return;
  end if;
  if (length(n) - length(replace(n, a_decl, ''))) / length(a_decl) <> 1 then raise exception 'anchor a_decl not found exactly once'; end if;
  n := replace(n, a_decl, a_decl || E'  v_landlord uuid;\n  v_rep uuid;\n  v_listing uuid;\n  v_claimed boolean := false;\n');
  if (length(n) - length(replace(n, a_scope2, ''))) / length(a_scope2) <> 1 then raise exception 'anchor a_scope2 not found exactly once'; end if;
  n := replace(n, a_scope2, a_scope2 || scope_check);
  if (length(n) - length(replace(n, a_rent_check, ''))) / length(a_rent_check) <> 1 then raise exception 'anchor a_rent_check not found exactly once'; end if;
  n := replace(n, a_rent_check, branches || a_rent_check);
  execute n;
end
$do$;
revoke execute on function public.agent_link_act(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.agent_link_act(uuid, uuid, text, jsonb) to service_role;
