import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { duckTestDatabase } from './duck-test-database.mjs';
const db = await duckTestDatabase({ port: 55452 });
const sql = db.sql;
let count = 0;
const check = async (name, run) => {
  await run();
  console.log('PASS ' + name);
  count++;
};
try {
  const owner = randomUUID(),
    member = randomUUID(),
    outsider = randomUUID();
  for (const id of [owner, member, outsider])
    await sql`insert into auth.users(id,is_anonymous) values(${id},false)`;
  await sql`insert into public.system_admins values(${owner},now())`;
  const room = (
    await sql`select public.create_room(${owner}::uuid,'Playlist test','','',${randomUUID()}::uuid) r`
  )[0].r;
  await sql`select public.join_room(${member}::uuid,${room.code},'Listener','')`;
  const ids = Array.from({ length: 35 }, (_, i) => 'playlist' + String(i).padStart(3, '0'));
  for (const id of ids)
    await sql`insert into public.songs(youtube_video_id,title,channel,thumbnail,duration) values(${id},${'Song ' + id},'Artist','https://i.ytimg.com/test.jpg',180)`;
  const library = async (actor, command, key = randomUUID()) =>
    (
      await sql`select public.library_command(${actor}::uuid,${key}::uuid,${sql.json(command)}::jsonb) r`
    )[0].r;
  const workspace = async (actor = owner) =>
    (await sql`select public.playlist_workspace(${actor}::uuid,${room.id}::uuid) r`)[0].r;
  const queue = async (actor, command, key = randomUUID()) =>
    (
      await sql`select public.playlist_enqueue(${actor}::uuid,${room.id}::uuid,${key}::uuid,${sql.json(command)}::jsonb) r`
    )[0].r;
  let personal, shared;
  await check(
    'private and shared playlists persist, deduplicate and preserve input order',
    async () => {
      personal = await library(owner, {
        action: 'playlist.save',
        name: 'Personal',
        video_ids: [ids[2], ids[0], ids[1]],
      });
      shared = await library(owner, {
        action: 'playlist.save',
        name: 'Room mix',
        room_id: room.id,
        video_ids: [ids[3]],
      });
      assert.equal(
        (
          await library(owner, {
            action: 'playlist.save',
            id: personal.id,
            video_ids: [ids[0], ids[4]],
          })
        ).added,
        1,
      );
      assert.deepEqual(
        (await workspace()).playlists
          .find((p) => p.id === personal.id)
          .items.map((i) => i.song.youtube_video_id),
        [ids[2], ids[0], ids[1], ids[4]],
      );
      assert.deepEqual(
        (await workspace(member)).playlists.map((p) => p.id),
        [shared.id],
      );
      await assert.rejects(workspace(outsider), /PERMISSION_DENIED/);
    },
  );
  await check('shared permissions and private ownership cannot be bypassed', async () => {
    await assert.rejects(
      library(member, { action: 'playlist.add', id: shared.id, video_id: ids[4] }),
      /PERMISSION_DENIED/,
    );
    await assert.rejects(
      library(member, { action: 'playlist.add', id: personal.id, video_id: ids[4] }),
      /PERMISSION_DENIED/,
    );
    await library(owner, { action: 'playlist.settings', id: shared.id, collaborative: true });
    await library(member, { action: 'playlist.add', id: shared.id, video_id: ids[4] });
    await assert.rejects(
      library(member, { action: 'playlist.delete', id: shared.id }),
      /PERMISSION_DENIED/,
    );
    await assert.rejects(
      library(outsider, { action: 'playlist.add', id: shared.id, video_id: ids[5] }),
      /PERMISSION_DENIED/,
    );
  });
  await check('reorder rejects stale snapshots and dropped/duplicated IDs', async () => {
    let p = (await workspace()).playlists.find((p) => p.id === personal.id);
    await assert.rejects(
      library(owner, {
        action: 'playlist.reorder',
        id: p.id,
        revision: p.revision,
        item_ids: p.items.slice(1).map((i) => i.id),
      }),
      /INVALID_INPUT/,
    );
    await library(owner, {
      action: 'playlist.reorder',
      id: p.id,
      revision: p.revision,
      item_ids: p.items.map((i) => i.id).reverse(),
    });
    await assert.rejects(
      library(owner, {
        action: 'playlist.reorder',
        id: p.id,
        revision: p.revision,
        item_ids: p.items.map((i) => i.id),
      }),
      /PLAYLIST_CHANGED/,
    );
    assert.equal((await workspace()).playlists.find((x) => x.id === p.id).items.length, 4);
  });
  await check('batch enqueues more than 20 tracks atomically with idempotency', async () => {
    const command = { video_ids: ids.slice(0, 30), mode: 'append', sequential: false },
      key = randomUUID();
    const result = await queue(owner, command, key);
    assert.equal(result.added, 30);
    assert.deepEqual(await queue(owner, command, key), result);
    assert.equal(
      (await sql`select count(*)::int n from public.queue_entries where room_id=${room.id}`)[0].n,
      30,
    );
    await assert.rejects(
      queue(owner, { ...command, video_ids: ids.slice(0, 1) }, key),
      /IDEMPOTENCY_CONFLICT/,
    );
  });
  await check(
    'queue capacity, authorization, duplicates and queue changes reject whole batch',
    async () => {
      await assert.rejects(
        queue(member, { video_ids: ids.slice(30), mode: 'replace', expected_queue: [] }),
        /PERMISSION_DENIED/,
      );
      await assert.rejects(
        queue(outsider, { video_ids: ids.slice(30), mode: 'append' }),
        /PERMISSION_DENIED/,
      );
      await assert.rejects(
        queue(owner, { video_ids: [ids[30], ids[0]], mode: 'append' }),
        /SONG_ALREADY_QUEUED/,
      );
      await assert.rejects(
        queue(owner, { video_ids: ids.slice(30), mode: 'replace', expected_queue: [] }),
        /QUEUE_CHANGED/,
      );
      await sql`update public.room_settings set max_queue=32 where room_id=${room.id}`;
      await assert.rejects(
        queue(member, { video_ids: ids.slice(30), mode: 'append' }),
        /QUEUE_FULL/,
      );
      assert.equal(
        (await sql`select count(*)::int n from public.queue_entries where room_id=${room.id}`)[0].n,
        30,
      );
      await sql`update public.room_settings set max_queue=100 where room_id=${room.id}`;
    },
  );
  await check(
    'automatic recent playlist records real playback once per run, excludes failed preparation',
    async () => {
      const q =
        await sql`select id from public.queue_entries where room_id=${room.id} order by position limit 2`;
      await sql`update public.queue_entries set status='PREPARING',playback_run_id=${randomUUID()} where id=${q[0].id}`;
      assert.equal((await workspace()).recent.length, 0);
      await sql`update public.queue_entries set status='FAILED' where id=${q[0].id}`;
      assert.equal((await workspace()).recent.length, 0);
      await sql`update public.queue_entries set status='PLAYING',playback_run_id=${randomUUID()} where id=${q[1].id}`;
      await sql`update public.queue_entries set status='PLAYING' where id=${q[1].id}`;
      assert.equal((await workspace()).recent[0].play_count, 1);
      await sql`update public.queue_entries set status='PLAYED' where id=${q[1].id}`;
      await sql`update public.queue_entries set status='PLAYING',playback_run_id=${randomUUID()} where id=${q[1].id}`;
      assert.equal((await workspace()).recent.length, 1);
      assert.equal((await workspace()).recent[0].play_count, 2);
    },
  );
  await check('replacement respects voting and preserves the currently playing song', async () => {
    const expected = (
      await sql`select id from public.queue_entries where room_id=${room.id} and status in ('QUEUED','PENDING') order by position,id`
    ).map((x) => x.id);
    const body = {
      video_ids: ids.slice(30),
      mode: 'replace',
      sequential: true,
      expected_queue: expected,
    };
    await sql`update public.room_settings set reorder_approval=true,queue_mode='MANUAL' where room_id=${room.id}`;
    await assert.rejects(queue(owner, body), /REORDER_REQUIRES_APPROVAL/);
    await sql`update public.room_settings set reorder_approval=false where room_id=${room.id}`;
    assert.equal((await queue(owner, body)).added, 5);
    assert.equal(
      (
        await sql`select count(*)::int n from public.queue_entries where room_id=${room.id} and status='PLAYING'`
      )[0].n,
      1,
    );
    assert.equal(
      (await sql`select queue_mode from public.room_settings where room_id=${room.id}`)[0]
        .queue_mode,
      'FIFO',
    );
  });
  await check(
    'RLS isolates private collections, songs and room recents; RPC writes are service-only',
    async () => {
      await sql.begin(async (tx) => {
        await tx`set local role authenticated`;
        await tx`select set_config('request.jwt.claim.sub',${outsider},true)`;
        assert.equal((await tx`select * from public.playlists`).length, 0);
        assert.equal((await tx`select * from public.playlist_items`).length, 0);
        assert.equal((await tx`select * from public.room_recent_tracks`).length, 0);
      });
      await assert.rejects(
        sql.begin(async (tx) => {
          await tx`set local role authenticated`;
          await tx`select public.playlist_enqueue(${member}::uuid,${room.id}::uuid,${randomUUID()}::uuid,'{}'::jsonb)`;
        }),
        /permission denied/,
      );
    },
  );
  await check(
    'banned member cannot read saved room playlist or recently played music',
    async () => {
      await sql`insert into public.bans values(${room.id},${member},now())`;
      await assert.rejects(workspace(member), /PERMISSION_DENIED/);
    },
  );
  await check(
    'retired member and duration limits do not block single or batch enqueue in existing rooms',
    async () => {
      const unlimited = (
        await sql`select public.create_room(${owner}::uuid,'No song limits','','',${randomUUID()}::uuid) r`
      )[0].r;
      await sql`select public.join_room(${member}::uuid,${unlimited.code},'Listener','')`;
      // Old room configuration remains stored but cannot restrict new requests.
      await sql`update public.room_settings set max_per_member=1,max_duration=30,max_queue=36 where room_id=${unlimited.id}`;
      await sql`update public.songs set duration=18000 where youtube_video_id=${ids[0]}`;
      const command = async (actor, body, key = randomUUID()) =>
        (
          await sql`select public.room_command(${actor}::uuid,${unlimited.id}::uuid,${key}::uuid,${sql.json(body)}::jsonb) r`
        )[0].r;
      const batch = async (actor, body, key = randomUUID()) =>
        (
          await sql`select public.playlist_enqueue(${actor}::uuid,${unlimited.id}::uuid,${key}::uuid,${sql.json(body)}::jsonb) r`
        )[0].r;
      for (const id of ids.slice(0, 31)) await command(member, { action: 'enqueue', video_id: id });
      const body = { video_ids: ids.slice(31), mode: 'append' },
        key = randomUUID();
      assert.equal((await batch(member, body, key)).added, 4);
      assert.equal((await batch(member, body, key)).added, 4);
      let stored = (await sql`select * from public.room_settings where room_id=${unlimited.id}`)[0];
      const settings = Object.fromEntries(
        Object.entries(stored).filter(
          ([key]) => !['room_id', 'updated_at', 'max_per_member', 'max_duration'].includes(key),
        ),
      );
      await command(owner, {
        action: 'settings',
        settings,
        name: 'No song limits',
        description: '',
      });
      await command(owner, {
        action: 'settings',
        settings: { ...settings, max_per_member: 2, max_duration: 60 },
        name: 'No song limits',
        description: '',
      });
      stored = (await sql`select * from public.room_settings where room_id=${unlimited.id}`)[0];
      assert.equal(stored.max_per_member, 1);
      assert.equal(stored.max_duration, 30);
      await sql`update public.room_settings set max_queue=35 where room_id=${unlimited.id}`;
      await sql`insert into public.songs(youtube_video_id,title,channel,thumbnail,duration) values('longtrack01','Long track','Artist','https://i.ytimg.com/test.jpg',18000)`;
      await assert.rejects(
        command(member, { action: 'enqueue', video_id: 'longtrack01' }),
        /QUEUE_FULL/,
      );
      await assert.rejects(
        batch(member, { video_ids: ['longtrack01'], mode: 'append' }),
        /QUEUE_FULL/,
      );
      await sql`update public.room_settings set max_queue=36 where room_id=${unlimited.id}`;
      assert.equal((await batch(member, { video_ids: ['longtrack01'], mode: 'append' })).added, 1);
      assert.equal(
        (
          await sql`select count(*)::int n from public.queue_entries where room_id=${unlimited.id}`
        )[0].n,
        36,
      );
      await assert.rejects(
        command(outsider, { action: 'enqueue', video_id: ids[0] }),
        /PERMISSION_DENIED/,
      );
      await sql`update public.room_settings set max_queue=40,requests_enabled=false where room_id=${unlimited.id}`;
      await assert.rejects(
        command(member, { action: 'enqueue', video_id: ids[0] }),
        /REQUESTS_DISABLED/,
      );
      await assert.rejects(
        batch(member, { video_ids: [ids[0]], mode: 'append' }),
        /REQUESTS_DISABLED/,
      );
      for (const signature of [
        'public.room_command(uuid,uuid,uuid,jsonb)',
        'public.playlist_enqueue(uuid,uuid,uuid,jsonb)',
        'public.bau_cua_command(uuid,uuid,uuid,uuid,jsonb,text)',
      ]) {
        assert.equal(
          (
            await sql`select has_function_privilege('authenticated',${signature},'execute') permitted`
          )[0].permitted,
          false,
        );
        assert.equal(
          (
            await sql`select has_function_privilege('service_role',${signature},'execute') permitted`
          )[0].permitted,
          true,
        );
      }
    },
  );
  console.log(`PLAYLIST DATABASE: ${count} checks passed.`);
} finally {
  await db.close();
}
