import { describe, expect, it, vi } from 'vitest';
import * as physics from '../../src/shared/billiards/physics';
import { BILLIARDS_BOT, billiardsStateSchema } from '../../src/shared/billiards/contracts';
import {
  CAROM,
  ballGroup,
  chooseShot,
  createBilliardsState,
  judge,
  rack,
  settleDepartures,
  transition,
} from '../../src/shared/billiards/engine';
import {
  H,
  POCKETS,
  R,
  W,
  firstContact,
  simulate,
  type Ball,
} from '../../src/shared/billiards/physics';

const a = '10000000-0000-4000-8000-000000000001',
  b = '10000000-0000-4000-8000-000000000002',
  room = '20000000-0000-4000-8000-000000000001',
  id = '30000000-0000-4000-8000-000000000001';
let seed = 3;
const random = {
  index: (n: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  },
};
const table = (mode: 'EIGHT' | 'NINE' | 'CAROM') => {
  let s = createBilliardsState(
    id,
    room,
    a,
    'An',
    { name: 'Bàn', mode, bot: null, target: 10 },
    0,
    random,
  );
  s = transition(s, b, 'Bình', { action: 'join' }, 0, random);
  return s;
};
const ball = (n: number, x: number, y: number): Ball => ({ n, x, y, on: true });

describe('Bi-a physics', () => {
  it('replays a shot exactly the same way every time', () => {
    const balls = rack('EIGHT', random);
    const one = simulate(balls, 0, { dx: 1, dy: 0.01, power: 1 }, POCKETS);
    const two = simulate(structuredClone(balls), 0, { dx: 1, dy: 0.01, power: 1 }, POCKETS);
    expect(two.balls).toEqual(one.balls);
    expect(two.pocketed).toEqual(one.pocketed);
    // Nothing leaves the cloth and no two balls overlap at rest.
    for (const x of one.balls.filter((x) => x.on)) {
      expect(x.x).toBeGreaterThanOrEqual(R - 0.01);
      expect(x.x).toBeLessThanOrEqual(W - R + 0.01);
      expect(x.y).toBeGreaterThanOrEqual(R - 0.01);
      expect(x.y).toBeLessThanOrEqual(H - R + 0.01);
      for (const y of one.balls.filter((y) => y.on && y.n !== x.n))
        expect(Math.hypot(x.x - y.x, x.y - y.y)).toBeGreaterThanOrEqual(2 * R - 0.1);
    }
  });

  it('passes the cue ball’s speed to a ball hit full and sinks a straight shot', () => {
    // Cue ball, object ball and corner pocket on one line.
    const balls = [ball(0, 300, 250), ball(1, 600, 250)];
    const r = simulate(balls, 0, { dx: 1, dy: 0, power: 0.5 }, POCKETS);
    expect(r.firstHit).toBe(1);
    // A full hit nearly stops the cue ball.
    const cue = r.balls.find((x) => x.n === 0)!;
    expect(cue.x).toBeLessThan(600);
    const straight = simulate(
      [ball(0, 600, 360), ball(1, 800, 430)],
      0,
      { dx: 200, dy: 70, power: 0.55 },
      POCKETS,
    );
    expect(straight.pocketed).toContain(1);
  });

  it('bounces off cushions and keeps carom balls on a table without pockets', () => {
    const r = simulate([ball(0, 500, 250)], 0, { dx: 0, dy: 1, power: 0.6 }, []);
    expect(r.events.some((e) => e.kind === 'rail')).toBe(true);
    expect(r.balls[0].on).toBe(true);
  });

  it('back spin draws the cue ball back, top spin follows through', () => {
    // A straight shot that sinks the object ball, so nothing comes back to meet the cue ball.
    const balls = () => [ball(0, 600, 360), ball(1, 800, 430)];
    const end = (y: number) => {
      const r = simulate(balls(), 0, { dx: 200, dy: 70, power: 0.55, spin: { x: 0, y } }, POCKETS);
      expect(r.pocketed).toContain(1);
      return r.balls.find((b) => b.n === 0)!.x;
    };
    const plain = end(0);
    expect(end(-0.9)).toBeLessThan(plain - 60);
    expect(end(0.9)).toBeGreaterThan(plain + 60);
  });

  it('side spin bends the rebound off a cushion and replays identically', () => {
    const shot = (x: number) =>
      simulate([ball(0, 500, 250)], 0, { dx: 0, dy: -1, power: 0.35, spin: { x, y: 0 } }, []);
    const plain = shot(0).balls[0].x;
    // Right-hand spin throws the ball to its right: here toward +x after the top cushion.
    expect(shot(0.9).balls[0].x).toBeGreaterThan(plain + 20);
    expect(shot(-0.9).balls[0].x).toBeLessThan(plain - 20);
    expect(shot(0.9).balls).toEqual(shot(0.9).balls);
  });

  it('finds the first ball on the aiming line', () => {
    const hit = firstContact([ball(0, 100, 250), ball(5, 400, 250), ball(6, 700, 250)], 0, 1, 0);
    expect(hit.ball?.n).toBe(5);
    expect(hit.x).toBeCloseTo(400 - 2 * R);
  });
});

describe('Bi-a rules', () => {
  it('never assigns the cue ball to solids and allows a cleared solids player to win', () => {
    expect(ballGroup(0)).toBe('CUE');
    let s = table('EIGHT');
    s.opening = false;
    s.ballInHand = false;
    s.groups = { a: 'SOLID', b: 'STRIPE' };
    s.balls = [ball(0, 600, 360), ball(8, 800, 430), ball(12, 200, 300)];
    s = transition(
      s,
      a,
      'An',
      { action: 'shoot', dx: 200, dy: 70, power: 0.55, place: null },
      1,
      random,
    );
    expect(s.result).toEqual({ winner: 'a', reason: 'EIGHT_POTTED' });
    expect(s.balls.find((b) => b.n === 0)?.on).toBe(true);
  });

  it('racks opposite groups in the rear corners for every shuffle', () => {
    for (let i = 0; i < 100; i++) {
      const balls = rack('EIGHT', random);
      expect(new Set(balls.map((b) => b.n)).size).toBe(16);
      expect(ballGroup(balls[11].n)).not.toBe(ballGroup(balls[15].n));
      expect(balls[5].n).toBe(8);
    }
  });

  it.each(['EIGHT', 'NINE'] as const)(
    '%s requires four distinct object balls on an empty break',
    (mode) => {
      const s = table(mode);
      const result = {
        balls: s.balls,
        firstHit: 1,
        pocketed: [],
        railAfterHit: true,
        cueTouched: [1],
        duration: 1,
      };
      const rails = (ns: number[]) =>
        ns.map((n) => ({ kind: 'rail' as const, n, t: 1, speed: 200 }));
      expect(judge(s, 'a', { ...result, events: rails([0, 1, 2, 3, 3]) }).foul).toMatch(/4 bi/);
      expect(judge(s, 'a', { ...result, events: rails([1, 2, 3, 4]) }).foul).toBeNull();
      expect(judge(s, 'a', { ...result, pocketed: [2], events: [] }).again).toBe(true);
    },
  );

  it('respotting the 8 on a legal break keeps the shooter; a scratch passes the turn', () => {
    const s = table('EIGHT');
    const result = {
      balls: s.balls,
      events: [],
      firstHit: 1,
      pocketed: [8],
      railAfterHit: false,
      cueTouched: [1],
      duration: 1,
    };
    expect(judge(s, 'a', result)).toMatchObject({
      again: true,
      win: false,
      lose: false,
      respot: [8],
    });
    expect(judge(s, 'a', { ...result, pocketed: [8, 0] })).toMatchObject({
      again: false,
      win: false,
      lose: false,
      respot: [8],
    });
  });

  it('rematches alternate the break, reset groups, and preserve shot sequence and score', () => {
    let s = table('NINE');
    s = transition(
      s,
      a,
      'An',
      { action: 'shoot', dx: 1, dy: 0, power: 0.2, place: null },
      1,
      random,
    );
    s = transition(s, a, 'An', { action: 'resign' }, 2, random);
    const seq = s.seq;
    s = transition(s, b, 'Bình', { action: 'rematch' }, 3, random);
    expect(s.seq).toBe(seq);
    expect(s.turn).toBe('b');
    expect(s.score[b]).toBe(1);
    expect(s.groups).toEqual({ a: null, b: null });
    expect(s.opening).toBe(true);
  });
  it('racks 16 balls with the 8 in the middle, 10 for 9 bi, 3 for phăng', () => {
    const eight = rack('EIGHT', random);
    expect(eight).toHaveLength(16);
    expect(eight[5].n).toBe(8);
    expect(rack('NINE', random)).toHaveLength(10);
    expect(rack('CAROM', random).map((x) => x.n)).toEqual([0, 1, 2]);
  });

  it('8 bi: the first legal pot chooses the groups; a scratch gives ball in hand', () => {
    let s = table('EIGHT');
    s.opening = false;
    s.balls = [ball(0, 600, 360), ball(3, 800, 430), ball(8, 300, 100), ball(12, 200, 300)];
    s = transition(
      s,
      a,
      'An',
      { action: 'shoot', dx: 200, dy: 70, power: 0.55, place: null },
      0,
      random,
    );
    expect(s.groups).toEqual({ a: 'SOLID', b: 'STRIPE' });
    expect(s.turn).toBe('a');
    const v = judge(s, 'a', {
      balls: s.balls,
      events: [],
      firstHit: 12,
      pocketed: [0],
      railAfterHit: true,
      cueTouched: [12],
      duration: 1,
    });
    expect(v.foul).toBe('bi cái rơi lỗ');
    expect(v.again).toBe(false);
  });

  it('8 bi: sinking the 8 before clearing your group loses the rack', () => {
    const s = table('EIGHT');
    s.opening = false;
    s.groups = { a: 'SOLID', b: 'STRIPE' };
    const v = judge(s, 'a', {
      balls: s.balls,
      events: [],
      firstHit: 1,
      pocketed: [8],
      railAfterHit: true,
      cueTouched: [1],
      duration: 1,
    });
    expect(v.lose).toBe(true);
  });

  it('9 bi: the lowest ball must be hit first and a legal 9 wins', () => {
    const s = table('NINE');
    s.opening = false;
    const base = { balls: s.balls, events: [], railAfterHit: true, duration: 1 };
    expect(judge(s, 'a', { ...base, firstHit: 4, pocketed: [], cueTouched: [4] }).foul).toBe(
      'chưa chạm bi 1 trước',
    );
    expect(judge(s, 'a', { ...base, firstHit: 1, pocketed: [9], cueTouched: [1] }).win).toBe(true);
    const foul = judge(s, 'a', { ...base, firstHit: 1, pocketed: [9, 0], cueTouched: [1] });
    expect(foul.win).toBe(false);
    expect(foul.respot).toEqual([9]);
  });

  it('phăng: a point needs the cue ball to touch both other balls', () => {
    const s = table('CAROM');
    const base = { balls: s.balls, events: [], pocketed: [], railAfterHit: false, duration: 1 };
    expect(
      judge(s, 'a', { ...base, firstHit: CAROM.red, cueTouched: [CAROM.red, CAROM.yellow] }).point,
    ).toBe(true);
    expect(judge(s, 'a', { ...base, firstHit: CAROM.red, cueTouched: [CAROM.red] }).point).toBe(
      false,
    );
  });

  it('checks turns and ball-in-hand placement', () => {
    const s = table('EIGHT');
    expect(() =>
      transition(s, b, 'Bình', { action: 'shoot', dx: 1, dy: 0, power: 1, place: null }, 0, random),
    ).toThrow('Chưa đến lượt');
    // On the break the cue ball stays behind the head string.
    expect(() =>
      transition(
        s,
        a,
        'An',
        { action: 'shoot', dx: 1, dy: 0, power: 1, place: { x: W / 2, y: H / 2 } },
        0,
        random,
      ),
    ).toThrow();
    const broke = transition(
      s,
      a,
      'An',
      { action: 'shoot', dx: 1, dy: 0, power: 1, place: { x: 200, y: 200 } },
      0,
      random,
    );
    expect(broke.shots).toHaveLength(1);
    expect(broke.shots[0].start.find((x) => x.n === 0)).toMatchObject({ x: 200, y: 200 });
    expect(billiardsStateSchema.parse(broke)).toEqual(broke);
  });

  it('the computer plays its turns on the server', () => {
    const s = createBilliardsState(
      id,
      room,
      a,
      'An',
      { name: 'Với máy', mode: 'NINE', bot: 2, target: 10 },
      0,
      random,
    );
    expect(s.seats.b?.id).toBe(BILLIARDS_BOT);
    expect(s.status).toBe('PLAYING');
    const plan = chooseShot(s, 'a', 3, random);
    const next = transition(
      s,
      a,
      'An',
      { action: 'shoot', ...plan.shot, place: plan.place },
      0,
      random,
    );
    // After our shot, the computer played until the turn came back (or the rack ended).
    expect(next.turn === 'a' || next.status === 'FINISHED').toBe(true);
  });

  it('a computer run can finish a 20-point carom game without getting stuck at 16', () => {
    const s = createBilliardsState(
      id,
      room,
      a,
      'An',
      { name: 'Phăng 20', mode: 'CAROM', bot: 1, target: 20 },
      0,
      random,
    );
    const simulation = vi.spyOn(physics, 'simulate').mockImplementation((balls, cue) => ({
      balls,
      events: [],
      pocketed: [],
      firstHit: 2,
      railAfterHit: false,
      cueTouched: cue === CAROM.yellow ? [0, 2] : [2],
      duration: 0,
    }));
    try {
      const next = transition(
        s,
        a,
        'An',
        { action: 'shoot', dx: 1, dy: 0, power: 0.5, place: null },
        1,
        random,
      );
      expect(next.points.b).toBe(20);
      expect(next.result).toEqual({ winner: 'b', reason: 'POINTS' });
    } finally {
      simulation.mockRestore();
    }
  });

  it('a player who leaves the room loses the rack', () => {
    const s = settleDepartures(table('CAROM'), [{ id: a, name: 'An', role: 'owner' }], 0);
    expect(s.result).toEqual({ winner: 'a', reason: 'LEFT' });
    expect(s.seats.b).toBeNull();
  });
});
