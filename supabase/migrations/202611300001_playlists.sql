-- Saved collections are independent of queue entries and playback history retention.
alter table public.playlists add column room_id uuid references public.rooms on delete cascade;
alter table public.playlists add column collaborative boolean not null default false;
alter table public.playlists add column revision bigint not null default 0;
alter table public.playlists add column source_url text;
alter table public.playlist_items add column position bigint not null default 0;
with ranked as (select id,row_number() over(partition by playlist_id order by created_at,id) n from public.playlist_items)
update public.playlist_items i set position=r.n from ranked r where i.id=r.id;
create index playlist_items_order on public.playlist_items(playlist_id,position,id);
create index playlists_room on public.playlists(room_id) where room_id is not null;

create table public.room_recent_tracks (
 room_id uuid references public.rooms on delete cascade,
 youtube_video_id text references public.songs on delete cascade,
 last_played_at timestamptz not null default now(),
 play_count int not null default 1,
 last_run_id uuid,
 primary key(room_id,youtube_video_id)
);
create index recent_tracks_order on public.room_recent_tracks(room_id,last_played_at desc);
alter table public.room_recent_tracks enable row level security;
revoke all on public.room_recent_tracks from anon,authenticated;
grant select on public.room_recent_tracks to authenticated;
grant all on public.room_recent_tracks to service_role;
create policy recent_member on public.room_recent_tracks for select to authenticated using(private.is_member(room_id));

create function private.remember_played_song() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.status='PLAYING' and (old.status is distinct from 'PLAYING' or old.playback_run_id is distinct from new.playback_run_id) then
  insert into public.room_recent_tracks(room_id,youtube_video_id,last_run_id) values(new.room_id,new.youtube_video_id,new.playback_run_id)
  on conflict(room_id,youtube_video_id) do update set
   last_played_at=excluded.last_played_at,play_count=public.room_recent_tracks.play_count+1,last_run_id=excluded.last_run_id
  where public.room_recent_tracks.last_run_id is distinct from excluded.last_run_id;
  if found then perform realtime.send('{}'::jsonb,'library.updated','room:'||new.room_id::text,true); end if;
 end if;
 return new;
end $$;
create trigger remember_played_song after update of status on public.queue_entries for each row execute function private.remember_played_song();
insert into public.room_recent_tracks(room_id,youtube_video_id,last_played_at,play_count)
 select h.room_id,q.youtube_video_id,max(h.played_at),count(*) from public.playback_history h join public.queue_entries q on q.id=h.entry_id
 where h.status='PLAYED' group by h.room_id,q.youtube_video_id;
insert into public.room_recent_tracks(room_id,youtube_video_id,last_run_id)
 select room_id,youtube_video_id,playback_run_id from public.queue_entries where status='PLAYING'
 on conflict(room_id,youtube_video_id) do update set last_run_id=excluded.last_run_id,last_played_at=now();

drop policy playlists_self on public.playlists;
create policy playlists_read on public.playlists for select to authenticated using(
 (room_id is null and user_id=auth.uid()) or (room_id is not null and private.is_member(room_id)));
drop policy items_self on public.playlist_items;
create policy items_read on public.playlist_items for select to authenticated using(exists(select 1 from public.playlists p where p.id=playlist_id));
create policy songs_playlist_read on public.songs for select to authenticated using(exists(select 1 from public.playlist_items i where i.youtube_video_id=songs.youtube_video_id));
create policy songs_recent_read on public.songs for select to authenticated using(exists(select 1 from public.room_recent_tracks t where t.youtube_video_id=songs.youtube_video_id));

create function public.playlist_workspace(p_actor uuid,p_room uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare manager boolean; begin
 if not exists(select 1 from public.room_members where room_id=p_room and user_id=p_actor) or exists(select 1 from public.bans where room_id=p_room and user_id=p_actor) then raise exception 'PERMISSION_DENIED'; end if;
 select role in ('owner','moderator') into manager from public.room_members where room_id=p_room and user_id=p_actor;
 return jsonb_build_object('playlists',coalesce((select jsonb_agg(x.item order by x.updated_at desc,x.id) from (
  select p.id,p.updated_at,to_jsonb(p)||jsonb_build_object('can_manage',case when p.room_id is null then p.user_id=p_actor else manager end,
  'can_edit',case when p.room_id is null then p.user_id=p_actor else manager or p.collaborative end,
  'items',coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'song',to_jsonb(s)) order by i.position,i.id) from public.playlist_items i join public.songs s on s.youtube_video_id=i.youtube_video_id where i.playlist_id=p.id),'[]'::jsonb)) item
  from public.playlists p where (p.room_id is null and p.user_id=p_actor) or p.room_id=p_room
 ) x),'[]'::jsonb),'recent',coalesce((select jsonb_agg(to_jsonb(t) order by t.last_played_at desc,t.song->>'youtube_video_id') from (
 select to_jsonb(s) song,r.last_played_at,r.play_count from public.room_recent_tracks r join public.songs s on s.youtube_video_id=r.youtube_video_id where r.room_id=p_room order by r.last_played_at desc,r.youtube_video_id limit 500
 ) t),'[]'::jsonb));
end $$;

-- Replace the old command entrypoint so old clients retain favorites/profile support.
create or replace function public.library_command(p_actor uuid,p_request uuid,p_command jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare op text:=p_command->>'action'; pid uuid:=(p_command->>'id')::uuid; rid uuid:=(p_command->>'room_id')::uuid;
 receipt private.operation_receipts; p public.playlists; manager boolean; editable boolean; result jsonb:='{}';
 ids text[]; v text; n bigint; added int:=0; item uuid; idx int:=0;
begin
 perform pg_advisory_xact_lock(hashtextextended(p_actor::text,0));
 select * into receipt from private.operation_receipts where actor=p_actor and request_id=p_request;
 if found then
  if receipt.scope<>'library' or receipt.payload<>p_command then raise exception 'IDEMPOTENCY_CONFLICT'; end if;
  return receipt.result;
 end if;
 insert into public.profiles(id,name) values(p_actor,'Thành viên') on conflict do nothing;
 if op='profile' then update public.profiles set name=p_command->>'name',updated_at=now() where id=p_actor;
 elsif op='favorite' then
  if (p_command->>'enabled')::boolean then insert into public.favorites values(p_actor,p_command->>'video_id',now()) on conflict do nothing;
  else delete from public.favorites where user_id=p_actor and youtube_video_id=p_command->>'video_id'; end if;
 else
  if pid is not null then select room_id into rid from public.playlists where id=pid; end if;
  if rid is not null then
   perform 1 from public.rooms where id=rid for update;
   if not exists(select 1 from public.room_members where room_id=rid and user_id=p_actor) or exists(select 1 from public.bans where room_id=rid and user_id=p_actor) then raise exception 'PERMISSION_DENIED'; end if;
   select role in ('owner','moderator') into manager from public.room_members where room_id=rid and user_id=p_actor;
  else manager:=true; end if;
  if op='playlist.create' or (op='playlist.save' and pid is null) then
   if not manager then raise exception 'PERMISSION_DENIED'; end if;
   if (select count(*) from public.playlists where (rid is null and user_id=p_actor and room_id is null) or (rid is not null and room_id=rid))>=50 then raise exception 'PLAYLIST_LIMIT'; end if;
   insert into public.playlists(user_id,name,room_id,source_url) values(p_actor,p_command->>'name',rid,p_command->>'source_url') returning * into p;
   pid:=p.id;
  else
   select * into p from public.playlists where id=pid for update;
   if not found or (p.room_id is null and p.user_id<>p_actor) then raise exception 'PERMISSION_DENIED'; end if;
  end if;
  editable:=manager or p.collaborative;
  if not editable then raise exception 'PERMISSION_DENIED'; end if;
  if op in ('playlist.rename','playlist.delete','playlist.settings') and not manager then raise exception 'PERMISSION_DENIED'; end if;
  if op='playlist.rename' then update public.playlists set name=p_command->>'name' where id=pid;
  elsif op='playlist.delete' then delete from public.playlists where id=pid;
  elsif op='playlist.settings' then update public.playlists set collaborative=(p_command->>'collaborative')::boolean where id=pid;
  elsif op in ('playlist.add','playlist.save') then
   ids:=case when op='playlist.add' then array[p_command->>'video_id'] else array(select jsonb_array_elements_text(p_command->'video_ids')) end;
   if cardinality(ids) not between 1 and 500 or exists(select 1 from unnest(ids) x where x !~ '^[A-Za-z0-9_-]{11}$') then raise exception 'INVALID_INPUT'; end if;
   if exists(select 1 from unnest(ids) x where not exists(select 1 from public.songs s where s.youtube_video_id=x)) then raise exception 'VIDEO_UNAVAILABLE'; end if;
   select count(*) into n from public.playlist_items where playlist_id=pid;
   if n+(select count(distinct x) from unnest(ids) x where not exists(select 1 from public.playlist_items i where i.playlist_id=pid and i.youtube_video_id=x))>500 then raise exception 'PLAYLIST_FULL'; end if;
   select coalesce(max(position),0) into n from public.playlist_items where playlist_id=pid;
   foreach v in array ids loop
    n:=n+1;
    insert into public.playlist_items(playlist_id,youtube_video_id,position) values(pid,v,n) on conflict do nothing;
    if found then added:=added+1; end if;
   end loop;
  elsif op='playlist.remove' then delete from public.playlist_items where playlist_id=pid and id=(p_command->>'item_id')::uuid;
  elsif op='playlist.reorder' then
   if p.revision is distinct from (p_command->>'revision')::bigint then raise exception 'PLAYLIST_CHANGED'; end if;
   if jsonb_array_length(p_command->'item_ids')<>(select count(*) from public.playlist_items where playlist_id=pid) or jsonb_array_length(p_command->'item_ids')<>(select count(distinct x) from jsonb_array_elements_text(p_command->'item_ids') x) then raise exception 'INVALID_INPUT'; end if;
   for item in select value::uuid from jsonb_array_elements_text(p_command->'item_ids') loop
    idx:=idx+1; update public.playlist_items set position=idx where id=item and playlist_id=pid;
    if not found then raise exception 'INVALID_INPUT'; end if;
   end loop;
  elsif op<>'playlist.create' then raise exception 'INVALID_INPUT'; end if;
  update public.playlists set revision=revision+1,updated_at=now() where id=pid;
  result:=jsonb_build_object('id',pid,'added',added);
  if rid is not null then
   update public.rooms set version=version+1 where id=rid;
   perform realtime.send('{}'::jsonb,'library.updated','room:'||rid::text,true);
  end if;
 end if;
 insert into private.operation_receipts values(p_actor,p_request,'library',p_command,result,now());
 return result;
end $$;

-- Server-validated video metadata only; this RPC is never executable by a browser role.
create function public.playlist_cache_songs(p_songs jsonb) returns void language sql security definer set search_path='' as $$
 insert into public.songs(youtube_video_id,title,channel,thumbnail,duration,verified_at)
 select s.youtube_video_id,s.title,s.channel,s.thumbnail,s.duration,s.verified_at
 from jsonb_to_recordset(p_songs) s(youtube_video_id text,title text,channel text,thumbnail text,duration int,verified_at timestamptz)
 on conflict(youtube_video_id) do update set title=excluded.title,channel=excluded.channel,thumbnail=excluded.thumbnail,duration=excluded.duration,verified_at=excluded.verified_at;
$$;
create table private.playlist_import_cache(actor uuid references auth.users on delete cascade,cache_key text,payload jsonb,expires_at timestamptz,primary key(actor,cache_key));
create function public.playlist_known_songs(p_ids text[]) returns jsonb language sql security definer set search_path='' as $$
 select coalesce(jsonb_agg(to_jsonb(s)),'[]'::jsonb) from public.songs s where youtube_video_id=any(p_ids) and verified_at>now()-interval '1 day';
$$;
create function public.playlist_import_cache(p_actor uuid,p_key text,p_payload jsonb default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; begin
 if p_payload is not null then
  delete from private.playlist_import_cache where actor=p_actor and expires_at<now();
  insert into private.playlist_import_cache values(p_actor,p_key,p_payload,now()+interval '10 minutes') on conflict(actor,cache_key) do update set payload=excluded.payload,expires_at=excluded.expires_at;
  return p_payload;
 end if;
 select payload into result from private.playlist_import_cache where actor=p_actor and cache_key=p_key and expires_at>now(); return result;
end $$;

-- Atomic batch: one room lock, one broadcast, one receipt. No silent truncation.
create function public.playlist_enqueue(p_actor uuid,p_room uuid,p_request uuid,p_command jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.rooms; s public.room_settings; role_name text; manager boolean; receipt private.operation_receipts; ids text[];
 v text; n bigint; total int; mine int; added int:=0; status_name text; result jsonb; replacing boolean:=p_command->>'mode'='replace';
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
 if exists(select 1 from public.songs where youtube_video_id=any(ids) and duration>s.max_duration) then raise exception 'SONG_TOO_LONG'; end if;
 if not s.allow_duplicates and exists(select 1 from public.queue_entries where room_id=p_room and youtube_video_id=any(ids) and (status in ('PLAYING','PREPARING') or (not replacing and status in ('QUEUED','PENDING')))) then raise exception 'SONG_ALREADY_QUEUED'; end if;
 select count(*),count(*) filter(where requested_by=p_actor) into total,mine from public.queue_entries where room_id=p_room and (status in ('PLAYING','PREPARING') or (not replacing and status in ('QUEUED','PENDING')));
 if total+cardinality(ids)>s.max_queue then raise exception 'QUEUE_FULL'; end if;
 if not manager and mine+cardinality(ids)>s.max_per_member then raise exception 'MEMBER_LIMIT'; end if;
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

do $$ declare f record; begin
 for f in select p.oid::regprocedure signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('playlist_workspace','playlist_enqueue','playlist_cache_songs','playlist_import_cache','playlist_known_songs','library_command') loop
 execute format('revoke all on function %s from public,anon,authenticated',f.signature);
 execute format('grant execute on function %s to service_role',f.signature);
 end loop;
end $$;
revoke all on function private.remember_played_song() from public,anon,authenticated;
