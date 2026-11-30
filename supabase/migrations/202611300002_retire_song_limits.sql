-- Retire per-member queue counts and per-video duration restrictions for every room.
-- Keep the two legacy columns as inert metadata for older snapshots/open tabs.
-- Settings commands ignore them; no existing room, queue, or playback row is changed.
-- Preserve queue capacity, requests/approval rules, authorization, receipts, and locks.

create or replace function public.room_command(p_actor uuid,p_room uuid,p_request uuid,p_command jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.rooms; s public.room_settings; ps public.playback_sessions; e public.queue_entries; next_e public.queue_entries; role_name text; op text:=p_command->>'action'; eid uuid:=(p_command->>'entry_id')::uuid; target uuid:=(p_command->>'user_id')::uuid; receipt private.operation_receipts; result jsonb; vid public.songs; new_run uuid; i int; entry_uuid uuid; settings_json jsonb; is_host boolean; proposal private.reorder_proposals; ordered_ids uuid[]; voters uuid[]; approval_count int; rejection_count int; target_index int; begin
 perform pg_advisory_xact_lock(hashtextextended(p_actor::text||p_request::text,0));
 select * into r from public.rooms where id=p_room for update;
 if not found then raise exception 'ROOM_NOT_FOUND'; end if;
 select role into role_name from public.room_members where room_id=p_room and user_id=p_actor;
 if role_name is null or exists(select 1 from public.bans where room_id=p_room and user_id=p_actor) then raise exception 'PERMISSION_DENIED'; end if;
 select * into receipt from private.operation_receipts where actor=p_actor and request_id=p_request;
 if found then if receipt.scope<>p_room::text or receipt.payload<>(p_command-'pin'||case when p_command ? 'pin' then jsonb_build_object('pin_digest',encode(extensions.digest(p_command->>'pin','sha256'),'hex')) else '{}'::jsonb end) then raise exception 'IDEMPOTENCY_CONFLICT'; end if; return receipt.result; end if;
 select * into s from public.room_settings where room_id=p_room;
 select * into ps from public.playback_sessions where room_id=p_room;
 is_host:=role_name in ('owner','moderator');
 if op in ('clear','approve','reject','reorder','kick','ban','unban','claim','heartbeat','release','next','ended','failed','play','pause','report','seek') and not is_host then raise exception 'PERMISSION_DENIED'; end if;
 if op in ('settings','moderator','demote','rotate_code') and role_name<>'owner' then raise exception 'PERMISSION_DENIED'; end if;

 update private.reorder_proposals set status=private.reorder_status(id) where room_id=p_room and status='OPEN';
 if op in ('reorder.propose','reorder.vote','reorder.cancel') then
 if not s.reorder_approval or s.queue_mode<>'MANUAL' then raise exception 'REORDER_VOTING_DISABLED'; end if;
 if op='reorder.propose' then
 if exists(select 1 from private.reorder_proposals where room_id=p_room and status='OPEN') then raise exception 'PROPOSAL_EXISTS'; end if;
 voters:=private.online_members(p_room);
 if not p_actor=any(voters) then raise exception 'PRESENCE_REQUIRED'; end if;
 if cardinality(voters)<2 then raise exception 'NOT_ENOUGH_ONLINE'; end if;
 ordered_ids:=private.queued_order(p_room); target_index:=(p_command->>'position')::int;
 -- Avoid proposals based on a stale client order without coupling to playback heartbeats.
 if p_command->'queue_ids' is distinct from to_jsonb(ordered_ids) then raise exception 'QUEUE_CHANGED'; end if;
 if eid is null or not eid=any(ordered_ids) or target_index is null or target_index<1 or target_index>cardinality(ordered_ids) or array_position(ordered_ids,eid)=target_index then raise exception 'INVALID_INPUT'; end if;
 insert into private.reorder_proposals(room_id,entry_id,requested_by,target_position,queue_order,electorate,required_votes)
 values(p_room,eid,p_actor,target_index,ordered_ids,voters,greatest(2,cardinality(voters)/2+1)) returning * into proposal;
 insert into private.reorder_votes values(proposal.id,p_actor,true);
 elsif op in ('reorder.vote','reorder.cancel') then
 select * into proposal from private.reorder_proposals where id=(p_command->>'proposal_id')::uuid and room_id=p_room for update;
 if not found or proposal.status<>'OPEN' then raise exception 'PROPOSAL_CLOSED'; end if;
 if op='reorder.cancel' then
 if proposal.requested_by is distinct from p_actor and not is_host then raise exception 'PERMISSION_DENIED'; end if;
 update private.reorder_proposals set status='CANCELLED' where id=proposal.id;
 else
 if not p_actor=any(proposal.electorate) then raise exception 'NOT_ELIGIBLE'; end if;
 if not p_actor=any(private.online_members(p_room)) then raise exception 'PRESENCE_REQUIRED'; end if;
 if jsonb_typeof(p_command->'approved') is distinct from 'boolean' then raise exception 'INVALID_INPUT'; end if;
 insert into private.reorder_votes values(proposal.id,p_actor,(p_command->>'approved')::boolean)
 on conflict(proposal_id,user_id) do update set approved=excluded.approved;
 select count(*) filter(where approved),count(*) filter(where not approved) into approval_count,rejection_count from private.reorder_votes where proposal_id=proposal.id;
 if approval_count>=proposal.required_votes then
 ordered_ids:=array_remove(proposal.queue_order,proposal.entry_id);
 ordered_ids:=coalesce(ordered_ids[1:proposal.target_position-1],'{}'::uuid[])||array[proposal.entry_id]||coalesce(ordered_ids[proposal.target_position:cardinality(ordered_ids)],'{}'::uuid[]);
 i:=0;
 foreach entry_uuid in array ordered_ids loop
 i:=i+1; update public.queue_entries set position=r.next_position+i,priority=0,updated_at=now() where id=entry_uuid and room_id=p_room and status='QUEUED';
 end loop;
 update public.rooms set next_position=next_position+i where id=p_room;
 update private.reorder_proposals set status='APPLIED' where id=proposal.id;
 elsif rejection_count>cardinality(proposal.electorate)-proposal.required_votes then
 update private.reorder_proposals set status='REJECTED' where id=proposal.id;
 end if;
 end if;
 end if;
 elsif op='enqueue' then
 if not s.requests_enabled and not is_host then raise exception 'REQUESTS_DISABLED'; end if;
 select * into vid from public.songs where youtube_video_id=p_command->>'video_id' and verified_at>now()-interval '1 day';
 if not found then raise exception 'VIDEO_UNAVAILABLE'; end if;
 if (select count(*) from public.queue_entries where room_id=p_room and status in ('PENDING','QUEUED','PREPARING','PLAYING'))>=s.max_queue then raise exception 'QUEUE_FULL'; end if;
 if not s.allow_duplicates and exists(select 1 from public.queue_entries where room_id=p_room and youtube_video_id=vid.youtube_video_id and status in ('PENDING','QUEUED','PREPARING','PLAYING')) then raise exception 'SONG_ALREADY_QUEUED'; end if;
 update public.rooms set next_position=next_position+1 where id=p_room returning next_position into i;
 insert into public.queue_entries(room_id,youtube_video_id,requested_by,position,status) values(p_room,vid.youtube_video_id,p_actor,i,case when s.require_approval and not is_host then 'PENDING' else 'QUEUED' end);
 elsif op in ('remove','approve','reject','vote') then
 select * into e from public.queue_entries where id=eid and room_id=p_room;
 if not found or e.status not in ('QUEUED','PENDING') then raise exception 'NOT_FOUND'; end if;
 if op='vote' then
 if not s.voting or e.status<>'QUEUED' then raise exception 'VOTING_DISABLED'; end if;
 if (p_command->>'enabled')::boolean then insert into public.votes values(e.id,p_actor,now()) on conflict do nothing; else delete from public.votes where entry_id=e.id and user_id=p_actor; end if;
 else
 if op='remove' and not is_host and not (s.allow_remove_own and e.requested_by=p_actor) then raise exception 'PERMISSION_DENIED'; end if;
 update public.queue_entries set status=case when op='approve' then 'QUEUED' else 'REMOVED' end,updated_at=now() where id=e.id;
 end if;
 elsif op='clear' then update public.queue_entries set status='REMOVED',updated_at=now() where room_id=p_room and status in ('QUEUED','PENDING');
 elsif op='reorder' then
 if s.reorder_approval then raise exception 'REORDER_REQUIRES_APPROVAL'; end if;
 if s.queue_mode<>'MANUAL' or (p_command->>'version')::bigint<>r.version then raise exception 'STALE_VERSION'; end if;
 if jsonb_array_length(p_command->'ids')<>(select count(*) from public.queue_entries where room_id=p_room and status='QUEUED') or (select count(distinct value) from jsonb_array_elements_text(p_command->'ids'))<>jsonb_array_length(p_command->'ids') then raise exception 'INVALID_INPUT'; end if;
 i:=0;
 for entry_uuid in select value::uuid from jsonb_array_elements_text(p_command->'ids') loop
 i:=i+1; update public.queue_entries set position=r.next_position+i,priority=0,updated_at=now() where id=entry_uuid and room_id=p_room and status='QUEUED'; if not found then raise exception 'INVALID_INPUT'; end if;
 end loop;
 update public.rooms set next_position=next_position+i where id=p_room;
 elsif op='rotate_code' then update public.rooms set code=upper(substr(encode(extensions.gen_random_bytes(8),'hex'),1,8)) where id=p_room;
 elsif op='settings' then
 settings_json:=p_command->'settings';
 if settings_json ? 'reorder_approval' and jsonb_typeof(settings_json->'reorder_approval')<>'boolean' then raise exception 'INVALID_INPUT'; end if;
 if coalesce((settings_json->>'reorder_approval')::boolean,s.reorder_approval) and settings_json->>'queue_mode'<>'MANUAL' then raise exception 'INVALID_INPUT'; end if;
 if settings_json ? 'playback_mode' and (jsonb_typeof(settings_json->'playback_mode')<>'string' or settings_json->>'playback_mode' not in ('HOST_ONLY','ALL_DEVICES')) then raise exception 'INVALID_INPUT'; end if;
 update public.room_settings set reorder_approval=coalesce((settings_json->>'reorder_approval')::boolean,s.reorder_approval),capacity=(settings_json->>'capacity')::int,max_queue=(settings_json->>'max_queue')::int,queue_mode=settings_json->>'queue_mode',playback_mode=coalesce(settings_json->>'playback_mode',s.playback_mode),voting=(settings_json->>'voting')::boolean,allow_duplicates=(settings_json->>'allow_duplicates')::boolean,allow_remove_own=(settings_json->>'allow_remove_own')::boolean,require_approval=(settings_json->>'require_approval')::boolean,auto_advance=(settings_json->>'auto_advance')::boolean,requests_enabled=(settings_json->>'requests_enabled')::boolean,locked=(settings_json->>'locked')::boolean,updated_at=now() where room_id=p_room;
 update public.rooms set name=p_command->>'name',description=p_command->>'description' where id=p_room;
 if p_command ? 'pin' then update private.room_pins set pin_hash=case when p_command->>'pin'='' then null else extensions.crypt(p_command->>'pin',extensions.gen_salt('bf',10)) end where room_id=p_room; end if;
 elsif op in ('kick','ban','unban','moderator','demote') then
 if target=r.owner_id or target=p_actor then raise exception 'PERMISSION_DENIED'; end if;
 if role_name='moderator' and exists(select 1 from public.room_members where room_id=p_room and user_id=target and role<>'member') then raise exception 'PERMISSION_DENIED'; end if;
 if op='ban' then insert into public.bans values(p_room,target,now()) on conflict do nothing; end if;
 if op='unban' then delete from public.bans where room_id=p_room and user_id=target;
 elsif op in ('moderator','demote') then update public.room_members set role=case when op='moderator' then 'moderator' else 'member' end where room_id=p_room and user_id=target;
 else delete from public.room_members where room_id=p_room and user_id=target; end if;
 if target=ps.controller_user then update public.playback_sessions set lease_until=now(),fence=fence+1,state='WAITING_FOR_HOST' where room_id=p_room; end if;
 elsif op='claim' then
 if ps.lease_until>now() and (ps.controller_id is distinct from (p_command->>'controller_id')::uuid or ps.controller_user is distinct from p_actor) then raise exception 'HOST_BUSY'; end if;
 update public.playback_sessions set controller_id=(p_command->>'controller_id')::uuid,controller_user=p_actor,fence=fence+1,lease_until=now()+interval '30 seconds',state=case when entry_id is null then 'IDLE' else 'NEEDS_USER_GESTURE' end,updated_at=now() where room_id=p_room;
 elsif op in ('heartbeat','release','next','ended','failed','play','pause','report','seek') then
 if ps.controller_id is distinct from (p_command->>'controller_id')::uuid or ps.controller_user is distinct from p_actor or ps.fence<>(p_command->>'fence')::bigint or ps.lease_until is null or ps.lease_until<=now() then raise exception 'STALE_HOST'; end if;
 if op='heartbeat' then update public.playback_sessions set lease_until=now()+interval '30 seconds',position=case when p_command ? 'run_id' and ps.run_id is not distinct from (p_command->>'run_id')::uuid then coalesce((p_command->>'position')::numeric,position) else position end,updated_at=now() where room_id=p_room;
 elsif op='release' then update public.playback_sessions set lease_until=now(),state='WAITING_FOR_HOST',fence=fence+1,updated_at=now() where room_id=p_room;
 else
 if ps.run_id is distinct from (p_command->>'run_id')::uuid then raise exception 'STALE_RUN'; end if;
 if op in ('next','ended','failed') or (op='play' and ps.entry_id is null) then
 if ps.entry_id is not null then
 update public.queue_entries set status=case op when 'ended' then 'PLAYED' when 'failed' then 'FAILED' else 'SKIPPED' end, failure_reason=case when op='failed' then 'PLAYER_ERROR' else null end,updated_at=now() where id=ps.entry_id;
 insert into public.playback_history(room_id,entry_id,run_id,status) values(p_room,ps.entry_id,ps.run_id,case op when 'ended' then 'PLAYED' when 'failed' then 'FAILED' else 'SKIPPED' end) on conflict do nothing;
 end if;
 if op='next' or op='play' or s.auto_advance then
 select q.* into next_e from public.queue_entries q where q.room_id=p_room and q.status='QUEUED'
 order by q.priority desc,case when s.queue_mode='VOTING' then -(select count(*) from public.votes v where v.entry_id=q.id) else 0 end,
 case when s.queue_mode='FAIR' then (select count(*) from public.queue_entries x where x.room_id=p_room and x.status='QUEUED' and x.requested_by is not distinct from q.requested_by and x.position<q.position) else 0 end,
 case when s.queue_mode='FAIR' and q.requested_by=(select requested_by from public.queue_entries where id=ps.entry_id) then 1 else 0 end,q.position,q.id limit 1;
 end if;
 new_run:=case when next_e.id is not null then gen_random_uuid() else null end;
 if next_e.id is not null then update public.queue_entries set status='PREPARING',playback_run_id=new_run,updated_at=now() where id=next_e.id; end if;
 update public.playback_sessions set entry_id=next_e.id,run_id=new_run,state=case when next_e.id is null then 'IDLE' else 'LOADING' end,intent=case when next_e.id is null then 'PAUSED' else 'PLAYING' end,position=0,updated_at=now() where room_id=p_room;
 elsif op='seek' then
 if p_command->>'position' is null or (p_command->>'position')::numeric not between 0 and 86400 then raise exception 'INVALID_INPUT'; end if;
 update public.playback_sessions set position=(p_command->>'position')::numeric,updated_at=now() where room_id=p_room;
 elsif op in ('play','pause') then update public.playback_sessions set position=coalesce((p_command->>'position')::numeric,position),intent=case when op='play' then 'PLAYING' else 'PAUSED' end,updated_at=now() where room_id=p_room;
 elsif op='report' then
 update public.playback_sessions set state=coalesce(p_command->>'state',state),intent=case when p_command->>'state' in ('PLAYING','PAUSED') then p_command->>'state' else intent end,position=coalesce((p_command->>'position')::numeric,position),updated_at=now() where room_id=p_room;
 if p_command->>'state'='PLAYING' then update public.queue_entries set status='PLAYING',updated_at=now() where id=ps.entry_id; end if;
 end if;
 end if;
 else raise exception 'INVALID_INPUT'; end if;
 update private.reorder_proposals set status=private.reorder_status(id) where room_id=p_room and status='OPEN';
 if op<>'heartbeat' or s.playback_mode='ALL_DEVICES' then update public.rooms set version=version+1,updated_at=now() where id=p_room; end if;
 if op in ('reorder.propose','reorder.vote','reorder.cancel','clear','settings','kick','ban','unban','moderator','demote','remove','approve','reject','reorder','claim','rotate_code') then insert into public.audit_logs(room_id,actor,action,details) values(p_room,p_actor,op,p_command-'pin'); end if;
 select jsonb_build_object('version',version,'playback',(select to_jsonb(p) from public.playback_sessions p where room_id=p_room)) into result from public.rooms where id=p_room;
 insert into private.operation_receipts values(p_actor,p_request,p_room::text,(p_command-'pin'||case when p_command ? 'pin' then jsonb_build_object('pin_digest',encode(extensions.digest(p_command->>'pin','sha256'),'hex')) else '{}'::jsonb end),result,now());
 return result;
end $$;

create or replace function public.playlist_enqueue(p_actor uuid,p_room uuid,p_request uuid,p_command jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.rooms; s public.room_settings; role_name text; manager boolean; receipt private.operation_receipts; ids text[];
 v text; n bigint; total int; added int:=0; status_name text; result jsonb; replacing boolean:=p_command->>'mode'='replace';
begin
 perform pg_advisory_xact_lock(hashtextextended(p_actor::text||p_request::text,0));
 select * into r from public.rooms where id=p_room for update;
 if not found then raise exception 'ROOM_NOT_FOUND'; end if;
 select role into role_name from public.room_members where room_id=p_room and user_id=p_actor;
 if role_name is null or exists(select 1 from public.bans where room_id=p_room and user_id=p_actor) then raise exception 'PERMISSION_DENIED'; end if;
 select * into receipt from private.operation_receipts where actor=p_actor and request_id=p_request;
 if found then if receipt.scope<>'playlist-queue:'||p_room or receipt.payload<>p_command then raise exception 'IDEMPOTENCY_CONFLICT'; end if; return receipt.result; end if;
 manager:=role_name in ('owner','moderator');
 select * into s from public.room_settings where room_id=p_room;
 if not s.requests_enabled and not manager then raise exception 'REQUESTS_DISABLED'; end if;
 if replacing then
  if not manager then raise exception 'PERMISSION_DENIED'; end if;
  if s.reorder_approval then raise exception 'REORDER_REQUIRES_APPROVAL'; end if;
  if p_command->'expected_queue' is distinct from coalesce((select jsonb_agg(id order by position,id) from public.queue_entries where room_id=p_room and status in ('QUEUED','PENDING')),'[]'::jsonb) then raise exception 'QUEUE_CHANGED'; end if;
 elsif coalesce((p_command->>'sequential')::boolean,false) then raise exception 'INVALID_INPUT'; end if;
 ids:=array(select jsonb_array_elements_text(p_command->'video_ids'));
 if cardinality(ids) not between 1 and 500 or cardinality(ids)<>(select count(distinct x) from unnest(ids) x) then raise exception 'INVALID_INPUT'; end if;
 if exists(select 1 from unnest(ids) x where not exists(select 1 from public.songs where youtube_video_id=x and verified_at>now()-interval '1 day')) then raise exception 'VIDEO_UNAVAILABLE'; end if;
 if not s.allow_duplicates and exists(select 1 from public.queue_entries where room_id=p_room and youtube_video_id=any(ids) and (status in ('PLAYING','PREPARING') or (not replacing and status in ('QUEUED','PENDING')))) then raise exception 'SONG_ALREADY_QUEUED'; end if;
 select count(*) into total from public.queue_entries where room_id=p_room and (status in ('PLAYING','PREPARING') or (not replacing and status in ('QUEUED','PENDING')));
 if total+cardinality(ids)>s.max_queue then raise exception 'QUEUE_FULL'; end if;
 if replacing then
  update public.queue_entries set status='REMOVED',updated_at=now() where room_id=p_room and status in ('QUEUED','PENDING');
  if coalesce((p_command->>'sequential')::boolean,false) then update public.room_settings set queue_mode='FIFO' where room_id=p_room; end if;
 end if;
 status_name:=case when s.require_approval and not manager then 'PENDING' else 'QUEUED' end;
 n:=r.next_position;
 foreach v in array ids loop
  n:=n+1; added:=added+1;
  insert into public.queue_entries(room_id,youtube_video_id,requested_by,position,status) values(p_room,v,p_actor,n,status_name);
 end loop;
 update public.rooms set next_position=n,version=version+1,updated_at=now() where id=p_room;
 insert into public.audit_logs(room_id,actor,action,details) values(p_room,p_actor,'playlist.enqueue',jsonb_build_object('added',added,'mode',p_command->>'mode','sequential',p_command->'sequential'));
 result:=jsonb_build_object('added',added,'skipped','[]'::jsonb);
 insert into private.operation_receipts values(p_actor,p_request,'playlist-queue:'||p_room,p_command,result,now()); return result;
end $$;

create or replace function public.bau_cua_command(p_actor uuid,p_room uuid,p_table uuid,p_request uuid,p_command jsonb,p_seed text)
returns jsonb language plpgsql security definer set search_path='' as $$
#variable_conflict use_column
declare op text:=p_command->>'action'; role_name text; s jsonb; e jsonb; m public.bau_cua_tables; r public.bau_cua_rounds;
 receipt private.bau_receipts; target uuid; sym text; amount bigint; old_amount bigint; need bigint; delta bigint; total bigint; personal bigint;
 manager boolean; member boolean; result jsonb; claim text; last_claim timestamptz; t uuid:=p_table; pe public.bau_cua_penalty_executions; qe public.queue_entries;
begin
 if p_request is null or p_command is null or p_seed !~ '^[0-9a-f]{64}$' then raise exception 'INVALID_INPUT'; end if;
 perform 1 from public.rooms where id=p_room for update;
 role_name:=private.game_access(p_room,p_actor); perform private.bau_lock();
 if p_table is not null and (not exists(select 1 from public.bau_cua_tables where id=p_table and room_id=p_room) or
 exists(select 1 from public.bau_cua_table_members where table_id=p_table and user_id=p_actor and banned)) then raise exception 'PERMISSION_DENIED'; end if;
 select * into receipt from private.bau_receipts where actor=p_actor and request_id=p_request;
 if found then
 if receipt.room_id<>p_room or receipt.table_id is distinct from p_table or receipt.command<>p_command then raise exception 'IDEMPOTENCY_CONFLICT'; end if;
 -- Replays never repeat a mutation or return an obsolete wallet/privileged snapshot.
 return private.bau_view(p_actor,p_room,case when op='leave' then null else coalesce(p_table,(receipt.result#>>'{table,id}')::uuid) end); end if;
 insert into public.bau_cua_settings(room_id) values(p_room) on conflict do nothing;
 select settings into s from public.bau_cua_settings where room_id=p_room;
 select settings into e from private.bau_economy;
 perform private.bau_wallet(p_actor);
 manager:=role_name='owner' or (role_name='moderator' and (s->>'moderatorManage')::boolean);
 if t is not null then
 select * into m from public.bau_cua_tables where id=t and room_id=p_room for update;
 if not found or m.closed then raise exception 'NOT_FOUND'; end if;
 if exists(select 1 from public.bau_cua_table_members where table_id=t and user_id=p_actor and banned) then raise exception 'PERMISSION_DENIED'; end if;
 if op<>'cancel' then perform private.bau_advance(t,p_seed); end if;
 select * into m from public.bau_cua_tables where id=t;
 select * into r from public.bau_cua_rounds where table_id=t order by number desc limit 1 for update;
 select exists(select 1 from public.bau_cua_table_members where table_id=t and user_id=p_actor and not spectator and not banned) into member;
 end if;
 if op='create' then
 if not (s->>'enabled')::boolean then raise exception 'BAU_DISABLED'; end if;
 if (select count(*) from public.bau_cua_tables where room_id=p_room and not closed)>=20 then raise exception 'BAU_TABLE_LIMIT'; end if;
 insert into public.bau_cua_tables(room_id,name,creator_id) values(p_room,p_command->>'name',p_actor) returning id into t;
 insert into public.bau_cua_table_members(table_id,user_id,online_until) values(t,p_actor,now()+interval '75 seconds');
 perform private.bau_emit(t,'table.created',p_actor);
 elsif op in ('daily','relief') then
 if op='daily' then
 claim:=(now() at time zone (e->>'timezone'))::date::text;
 if not (e->>'dailyEnabled')::boolean or exists(select 1 from public.coin_claims where user_id=p_actor and kind='DAILY' and claim_key=claim) then raise exception 'BAU_BONUS_UNAVAILABLE'; end if;
 amount:=(e->>'dailyAmount')::bigint;
 else
 select max(created_at) into last_claim from public.coin_claims where user_id=p_actor and kind='RELIEF';
 if not (e->>'reliefEnabled')::boolean or (select w.total from public.coin_wallets w where user_id=p_actor)>=(e->>'reliefThreshold')::bigint
 or last_claim>now()-make_interval(hours=>(e->>'reliefHours')::int) then raise exception 'BAU_BONUS_UNAVAILABLE'; end if;
 claim:=p_request::text; amount:=(e->>'reliefAmount')::bigint;
 end if;
 insert into public.coin_claims(user_id,kind,claim_key,amount) values(p_actor,upper(op),claim,amount);
 perform private.bau_money(p_actor,amount,0,upper(op)||'_BONUS',op||':'||claim);
 elsif op='settings' then
 if role_name<>'owner' or p_command->'confirmed' is distinct from 'true'::jsonb or not private.bau_valid_settings(p_command->'settings') then raise exception 'PERMISSION_DENIED'; end if;
 update public.bau_cua_settings set settings=p_command->'settings',updated_at=now() where room_id=p_room;
 insert into public.audit_logs(room_id,actor,action,details) values(p_room,p_actor,'bau.settings',jsonb_build_object('effective','next_round','settings',p_command->'settings'));
 elsif op in ('economy','adjust') then
 if not private.bau_system_admin(p_actor) or length(trim(p_command->>'reason'))<5 then raise exception 'PERMISSION_DENIED'; end if;
 if op='adjust' then
 target:=(p_command->>'user')::uuid; perform private.game_access(p_room,target); perform private.bau_wallet(target);
 if not private.game_integer(p_command->'amount',-1000000,1000000,false) or (p_command->>'amount')::bigint=0 then raise exception 'INVALID_INPUT'; end if;
 perform private.bau_money(target,(p_command->>'amount')::bigint,0,'ADMIN_ADJUSTMENT','admin:'||p_request::text);
 else
 e:=p_command->'economy';
 if jsonb_typeof(e)<>'object' or (select array_agg(key order by key) from jsonb_object_keys(e) key) is distinct from
 array['dailyAmount','dailyEnabled','initial','reliefAmount','reliefEnabled','reliefHours','reliefThreshold','timezone']::text[]
 or not private.game_integer(e->'initial',100,1000000,false) or not private.game_integer(e->'dailyAmount',1,1000000,false)
 or not private.game_integer(e->'reliefAmount',1,1000000,false) or not private.game_integer(e->'reliefThreshold',1,1000000,false)
 or not private.game_integer(e->'reliefHours',1,72,false) or e->>'timezone' not in ('UTC','Asia/Ho_Chi_Minh')
 or jsonb_typeof(e->'dailyEnabled') is distinct from 'boolean' or jsonb_typeof(e->'reliefEnabled') is distinct from 'boolean' then raise exception 'INVALID_INPUT'; end if;
 update private.bau_economy set settings=e,updated_at=now();
 end if;
 insert into public.audit_logs(room_id,actor,action,details) values(p_room,p_actor,'bau.'||op,p_command);
 elsif op='restore' then
 if role_name<>'owner' and not (role_name='moderator' and (s->>'moderatorRestore')::boolean) then raise exception 'PERMISSION_DENIED'; end if;
 select * into pe from public.bau_cua_penalty_executions where id=(p_command->>'penalty')::uuid and room_id=p_room;
 select q.* into qe from public.queue_entries q join public.bau_cua_penalty_songs b on b.entry_id=q.id and b.penalty_id=pe.id and not b.restored
 where q.id=(p_command->>'entry')::uuid and q.room_id=p_room and q.requested_by=pe.user_id and q.status='REMOVED' and q.failure_reason='BAU_CUA_PENALTY:'||pe.id::text for update of q;
 if qe.id is null then raise exception 'BAU_RESTORE_UNAVAILABLE'; end if;
 if not exists(select 1 from public.room_members where room_id=p_room and user_id=qe.requested_by) or exists(select 1 from public.bans where room_id=p_room and user_id=qe.requested_by) then raise exception 'PERMISSION_DENIED'; end if;
 if exists(select 1 from public.room_settings rs where rs.room_id=p_room and
 ((select count(*) from public.queue_entries where room_id=p_room and status in ('PENDING','QUEUED','PREPARING','PLAYING'))>=rs.max_queue
 or (not rs.allow_duplicates and exists(select 1 from public.queue_entries where room_id=p_room and youtube_video_id=qe.youtube_video_id and status in ('PENDING','QUEUED','PREPARING','PLAYING'))))) then raise exception 'QUEUE_FULL'; end if;
 update public.rooms set next_position=next_position+1,version=version+1,updated_at=now() where id=p_room;
 update public.queue_entries set status='QUEUED',position=(select next_position from public.rooms where id=p_room),priority=0,failure_reason=null,updated_at=now() where id=qe.id;
 update public.bau_cua_penalty_songs set restored=true,restored_at=now() where penalty_id=pe.id and entry_id=qe.id;
 insert into public.audit_logs(room_id,actor,action,details) values(p_room,p_actor,'bau.restore',jsonb_build_object('penalty',pe.id,'entry',qe.id));
 insert into private.bau_outbox(room_id,table_id,round_id,version,kind,topic) select p_room,pe.table_id,pe.round_id,version,'queue.updated','room:'||p_room::text from public.rooms where id=p_room;
 else
 if t is null then raise exception 'NOT_FOUND'; end if;
 if op='join' then
 if not (s->>'enabled')::boolean or m.closed then raise exception 'BAU_DISABLED'; end if;
 if (p_command->>'spectator')::boolean and not (s->>'spectators')::boolean then raise exception 'PERMISSION_DENIED'; end if;
 if not (p_command->>'spectator')::boolean and not coalesce(member,false) and
 (select count(*) from public.bau_cua_table_members where table_id=t and not spectator and not banned)>=(s->>'capacity')::int then raise exception 'BAU_TABLE_LIMIT'; end if;
 if m.dealer_id=p_actor and (p_command->>'spectator')::boolean then raise exception 'BAU_PHASE'; end if;
 insert into public.bau_cua_table_members(table_id,user_id,spectator,online_until) values(t,p_actor,(p_command->>'spectator')::boolean,now()+interval '75 seconds')
 on conflict(table_id,user_id) do update set spectator=excluded.spectator,online_until=excluded.online_until;
 perform private.bau_emit(t,'member.joined',p_actor);
 elsif op='watch' then
 update public.bau_cua_table_members set online_until=now()+interval '75 seconds' where table_id=t and user_id=p_actor and not banned;
 elsif op='leave' then
 update public.bau_cua_table_members set spectator=true,online_until=now() where table_id=t and user_id=p_actor;
 delete from public.bau_cua_dealer_queue where table_id=t and user_id=p_actor;
 if m.dealer_id=p_actor and (r.id is null or r.status in ('RESULT','CANCELLED')) then perform private.bau_assign(t,null); end if;
 perform private.bau_emit(t,'member.left',p_actor);
 elsif op in ('bet','undo') then
 if not coalesce(member,false) or m.dealer_id=p_actor then raise exception 'PERMISSION_DENIED'; end if;
 if r.id is distinct from (p_command->>'round')::uuid or r.status<>'BETTING_OPEN' or r.deadline<=clock_timestamp() or m.status='PAUSED' then raise exception 'BAU_BET_CLOSED'; end if;
 sym:=p_command->>'symbol'; if sym not in ('BAU','CUA','TOM','CA','GA','NAI') then raise exception 'INVALID_INPUT'; end if;
 select coalesce(sum(amount),0) into personal from public.bau_cua_bets where round_id=r.id and user_id=p_actor;
 select amount into old_amount from public.bau_cua_bets where round_id=r.id and user_id=p_actor and symbol=sym;
 if op='undo' then
 if not (r.settings->>'undoBet')::boolean or old_amount is null then raise exception 'BAU_BET_CLOSED'; end if;
 amount:=-old_amount; delete from public.bau_cua_bets where round_id=r.id and user_id=p_actor and symbol=sym;
 else
 if not private.game_integer(p_command->'amount',1,1000000,false) then raise exception 'INVALID_INPUT'; end if;
 amount:=(p_command->>'amount')::bigint;
 if amount<(r.settings->>'minBet')::bigint or amount>(r.settings->>'maxBet')::bigint or personal+amount>(r.settings->>'playerLimit')::bigint
 or r.stake_total+amount>(r.settings->>'tableLimit')::bigint or (not (r.settings->>'customStake')::boolean and amount not in (100,500,1000)) then raise exception 'BAU_BET_LIMIT'; end if;
 insert into public.bau_cua_bets(round_id,user_id,symbol,amount) values(r.id,p_actor,sym,amount)
 on conflict(round_id,user_id,symbol) do update set amount=public.bau_cua_bets.amount+excluded.amount,updated_at=now();
 end if;
 need:=private.bau_liability(private.bau_stakes(r.id)); delta:=need-r.collateral;
 if delta>(select available from public.coin_wallets where user_id=r.dealer_id) then raise exception 'BAU_COLLATERAL'; end if;
 perform private.bau_money(p_actor,-amount,amount,case when op='bet' then 'BET_RESERVED' else 'BET_REFUND' end,'bet:'||p_request::text);
 perform private.bau_money(r.dealer_id,-delta,delta,'DEALER_RESERVED','collateral:'||p_request::text);
 update public.bau_cua_rounds set collateral=need,stake_total=stake_total+amount where id=r.id;
 perform private.bau_emit(t,case when op='bet' then 'bet.accepted' else 'bet.cancelled' end,p_actor);
 elsif op='volunteer' then
 if not coalesce(member,false) or (select available from public.coin_wallets where user_id=p_actor)<(s->>'dealerMinimum')::bigint then raise exception 'BAU_INSUFFICIENT_COINS'; end if;
 insert into public.bau_cua_dealer_queue(table_id,user_id) values(t,p_actor) on conflict do nothing;
 if m.dealer_id is null and (r.id is null or r.status in ('RESULT','CANCELLED')) then perform private.bau_rotate(t,s); end if;
 perform private.bau_emit(t,'dealer.queued',p_actor);
 elsif op='withdraw' then
 delete from public.bau_cua_dealer_queue where table_id=t and user_id=p_actor;
 perform private.bau_emit(t,'dealer.withdrawn',p_actor);
 elsif op in ('assign','release') then
 if op='assign' and not manager or op='release' and m.dealer_id is distinct from p_actor and not manager then raise exception 'PERMISSION_DENIED'; end if;
 if r.id is not null and r.status not in ('RESULT','CANCELLED') then raise exception 'BAU_PHASE'; end if;
 target:=case when op='assign' then (p_command->>'user')::uuid else null end;
 if target is not null then
 perform private.game_access(p_room,target);
 if not exists(select 1 from public.bau_cua_table_members b join public.coin_wallets w on w.user_id=b.user_id where b.table_id=t and b.user_id=target and not b.spectator and not b.banned and b.online_until>now() and w.available>=(s->>'dealerMinimum')::bigint) then raise exception 'BAU_DEALER_REQUIRED'; end if;
 end if; perform private.bau_assign(t,target);
 elsif op='start' then
 if m.dealer_id is distinct from p_actor and not manager then raise exception 'PERMISSION_DENIED'; end if;
 perform private.bau_start(t,p_seed);
 elsif op in ('advance','shake','reveal') then
 if op<>'advance' and m.dealer_id is distinct from p_actor then raise exception 'PERMISSION_DENIED'; end if;
 if op in ('shake','reveal') then
 if (op='shake' and r.status<>'BETTING_LOCKED') or (op='reveal' and r.status<>'SHAKING') or r.action_at is null or r.action_at>now() then raise exception 'BAU_PHASE'; end if;
 -- A real transition in the dealer's window, after the full configured minimum duration.
 update public.bau_cua_rounds set deadline=now() where id=r.id;
 perform private.bau_emit(t,case when op='shake' then 'dice.shaking' else 'dice.revealed' end,p_actor);
 perform private.bau_advance(t,p_seed);
 end if;
 elsif op in ('kick','unban') then
 if not manager then raise exception 'PERMISSION_DENIED'; end if;
 target:=(p_command->>'user')::uuid;
 if target=p_actor or target=(select owner_id from public.rooms where id=p_room) then raise exception 'PERMISSION_DENIED'; end if;
 if op='unban' then update public.bau_cua_table_members set banned=false where table_id=t and user_id=target;
 else update public.bau_cua_table_members set banned=(p_command->>'ban')::boolean,spectator=true,online_until=now() where table_id=t and user_id=target;
 delete from public.bau_cua_dealer_queue where table_id=t and user_id=target;
 end if;
 if m.dealer_id=target and (r.id is null or r.status in ('RESULT','CANCELLED')) then perform private.bau_assign(t,null); end if;
 perform private.bau_emit(t,'member.'||op,p_actor,jsonb_build_object('user',target));
 elsif op in ('pause','resume','cancel','close') then
 if not manager then raise exception 'PERMISSION_DENIED'; end if;
 if op='pause' then
 if r.id is not null and r.status not in ('RESULT','CANCELLED') then
 update public.bau_cua_tables set pause_after_round=true where id=t;
 else update public.bau_cua_tables set status='PAUSED',pause_after_round=false where id=t; end if;
 elsif op='resume' then
 if m.status<>'PAUSED' then raise exception 'BAU_PHASE'; end if;
 update public.bau_cua_tables set status='WAITING_FOR_DEALER' where id=t;
 elsif op='cancel' then
 if length(trim(p_command->>'reason'))<5 then raise exception 'INVALID_INPUT'; end if;
 perform private.bau_cancel(t,p_command->>'reason');
 else
 if m.name is distinct from p_command->>'name' then raise exception 'DELETE_NAME_MISMATCH'; end if;
 if r.id is not null and r.status not in ('RESULT','CANCELLED') then raise exception 'BAU_PHASE'; end if;
 update public.bau_cua_tables set closed=true,status='PAUSED' where id=t;
 perform private.bau_assign(t,null);
 end if;
 perform private.bau_emit(t,'table.'||op,p_actor);
 insert into public.audit_logs(room_id,actor,action,details) values(p_room,p_actor,'bau.'||op,p_command||jsonb_build_object('table',t));
 elsif op='reaction' then
 if not exists(select 1 from public.bau_cua_table_members where table_id=t and user_id=p_actor and not banned) or p_command->>'emoji' not in ('❤️','👏','🎉','🦀','😮','🍀') then raise exception 'PERMISSION_DENIED'; end if;
 if not public.consume_rate_limit('bau.reaction:'||p_actor::text,6,10) then raise exception 'RATE_LIMITED'; end if;
 perform private.bau_emit(t,'reaction',p_actor,jsonb_build_object('emoji',p_command->>'emoji'));
 else raise exception 'INVALID_INPUT'; end if;
 end if;
 perform private.bau_flush(p_room);
 result:=private.bau_view(p_actor,p_room,case when op='leave' then null else t end);
 insert into private.bau_receipts(actor,request_id,room_id,table_id,command,result) values(p_actor,p_request,p_room,p_table,p_command,result);
 return result;
end $$;

revoke all on function public.room_command(uuid,uuid,uuid,jsonb),public.playlist_enqueue(uuid,uuid,uuid,jsonb),public.bau_cua_command(uuid,uuid,uuid,uuid,jsonb,text) from public,anon,authenticated;
grant execute on function public.room_command(uuid,uuid,uuid,jsonb),public.playlist_enqueue(uuid,uuid,uuid,jsonb),public.bau_cua_command(uuid,uuid,uuid,uuid,jsonb,text) to service_role;
