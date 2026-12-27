// Checks that need the drawn world. Paste into the console of the game opened with ?debug; returns a text report.
// Set window.checkParts = 'courses', 'lifts' or 'lifts:<part of a name>' before to run only a part.
(async () => {
  const g = window.game;
  const w = g.world;
  const meta = w.resort.meta;
  const parts = window.checkParts || 'courses lifts';
  const out = [`${meta.id}`];
  const DT = 1 / 30;
  const pause = () => new Promise((r) => setTimeout(r, 0));

  // Distance of every drawn tower and machine from the race lines.
  const line = (c) => {
    g.begin({ ...g.request, mode: 'race', course: c.id, opponents: 0, traffic: 0, ski: 'giant' });
    return g.course.raceLine;
  };
  const near = (l, x, z) => {
    let best = Infinity;
    for (let i = 0; i + 3 < l.length; i += 2) {
      const ex = l[i + 2] - l[i];
      const ez = l[i + 3] - l[i + 1];
      const t = Math.max(0, Math.min(1, ((x - l[i]) * ex + (z - l[i + 1]) * ez) / (ex * ex + ez * ez || 1)));
      best = Math.min(best, Math.hypot(x - l[i] - t * ex, z - l[i + 1] - t * ez));
    }
    return best;
  };
  const trees = w.resort.rasters.trees;
  if (parts.includes('courses'))
    for (const c of meta.courses) {
      const l = line(c);
      const least = (s, from) => {
        let b = Infinity;
        for (let i = 0; i < s.length; i += 3) if (Math.hypot(s[i] - l[0], s[i + 1] - l[1]) > from) b = Math.min(b, near(l, s[i], s[i + 1]) - s[i + 2]);
        return b.toFixed(1);
      };
      let tree = Infinity;
      for (let i = 0; i < trees.length; i += 4) tree = Math.min(tree, Math.hypot(trees[i] - l[0], trees[i + 1] - l[1]) < 6000 ? near(l, trees[i], trees[i + 1]) : Infinity);
      out.push(`${c.id}: nearest tower ${least(w.lifts.solids, 0)} m, snow gun ${least(w.props.solids, 0)} m, tree ${tree.toFixed(1)} m`);
      await pause();
    }
  if (!parts.includes('lifts')) return out.join('\n');

  /*
   * Every lift with the keys of a player: line, seat, skip, off in time; then once without a key at the exit.
   *  a) the planned way ends at least 1 m inside a piste, or the lift says why it cannot
   *  b) 12 s without a key after getting off: no crash, below 1 m/s within 15 m
   *  c) by himself from the ramp along the planned way, and from its end 10 s along the piste: still on it
   *  d) the ride and the planned way keep 1 m from everything solid and stay above the snow
   *  e) no jump anywhere between the line and the slope: 5 cm, 0.5 m/s, 5 degrees per frame
   *  f) missed exit: the lift stops with 0.5 to 1.25 m/s2, the skier falls or is helped off, no carrier hits him, it
   *     starts again and he stands
   */
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  const only = /lifts:(.+)/.exec(parts)?.[1];
  const toPiste = (x, z) => {
    const d = w.terrain.pisteDistance(x, z);
    if (d > -31) return d;
    return -Math.max(32, Math.min(...meta.pistes.map((p) => near(p.line, x, z) - p.width / 2)));
  };
  const clear = (x, z, max) => {
    let lo = 0;
    let hi = max;
    if (!w.obstacles.query(x, z, max)) return max;
    if (w.obstacles.query(x, z, 0.01)) return 0;
    while (hi - lo > 0.02) {
      const m = (lo + hi) / 2;
      if (w.obstacles.query(x, z, m)) hi = m;
      else lo = m;
    }
    return lo;
  };
  // The leisure skier of the game, who makes linked turns down the piste with the input of a player.
  const { Pilot } = await import('/src/physics/pilot.ts');
  const guide = (piste, x, z) => {
    const l = piste.line;
    let k = 0;
    let d = Infinity;
    for (let i = 0; i + 13 < l.length; i += 2) {
      const e = Math.hypot(l[i] - x, l[i + 1] - z);
      if (e < d) {
        d = e;
        k = i;
      }
    }
    return new Pilot(l.slice(k), { skill: 0.4, style: 'cruise', width: piste.width * 0.72, seed: 1 });
  };

  const draw = g.renderer.render;
  const read = g.input.read;
  const Sim = g.sim.constructor.prototype;
  const crash = Sim.crash;
  let why = '';
  g.renderer.render = () => {};
  Sim.crash = function (r) {
    if (this === g.sim) why ||= r;
    return crash.call(this, r);
  };
  const keys = { go: false };
  const hands = (_dt, c) => {
    c.steer = c.brake = c.wedge = c.airYaw = c.airPitch = 0;
    c.tuck = keys.go ? 1 : 0;
    c.push = keys.go;
    c.jump = false;
  };
  const still = (_dt, c) => {
    c.steer = c.brake = c.wedge = c.tuck = c.airYaw = c.airPitch = 0;
    c.jump = c.push = false;
  };
  const FINE = 1 / 60;
  let s = g.sim.state;
  const pose = { x: 0, y: 0, z: 0, hx: 0, hz: -1, slope: 0, speed: 0, dock: 0 };

  /** One ride from the entrance of the line to the snow at the top. `miss`: no key at the exit. */
  const travel = (i, miss) => {
    const r = { fault: '', note: '', seat: 0, left: 0, wait: 0, step: 0, dv: 0, turn: 0, gap: Infinity, ground: Infinity, dec: 0, rate: 1, slip: false, near: Infinity, starts: -1 };
    g.input.read = hands;
    keys.go = false;
    g.begin({ ...g.request, mode: 'free', spawn: 0, opponents: 0, traffic: 0, ski: 'allmountain' });
    const at = w.lifts.boarding(i);
    g.place({ x: at.x, z: at.z, heading: 0, aim: 0, line: [] });
    s = g.sim.state;
    g.tick(FINE);
    if (!g.ride) g.interact();
    const l = w.lifts.lifts[i];
    if (!g.ride) return { ...r, fault: 'cannot board' };
    if (g.ride.lift.id !== l.lift.id) {
      // Another lift boards at the same place: look at this one directly.
      r.note = ` (its place boards ${g.ride.lift.name || 'another lift'})`;
      g.takeLift(i);
    }
    let last = null;
    let fresh = 0;
    let sat = -1;
    let gone = false;
    let t = 0;
    for (; g.ride && t < 240; t += FINE) {
      const ride = g.ride;
      keys.go = ride.phase === 'queue' || ride.phase === 'board' || (!miss && ['now', 'letgo', 'doors'].includes(ride.cue));
      if (ride.phase === 'ride' && sat < 0) sat = t;
      if (sat >= 0 && !gone && t > sat + 2 && ride.canSkip) {
        g.skipLift();
        gone = true;
        r.left = ride.remaining;
        fresh = 3;
      }
      const rate = l.drive.rate;
      g.tick(FINE);
      if (l.drive.rate < rate) r.dec = Math.max(r.dec, ((rate - l.drive.rate) * l.lift.speed) / FINE);
      r.rate = Math.min(r.rate, l.drive.rate);
      const q = { x: s.com.x, y: s.com.y, z: s.com.z, h: s.heading, vx: s.vel.x, vy: s.vel.y, vz: s.vel.z };
      if (last && fresh-- <= 0) {
        r.step = Math.max(r.step, Math.hypot(q.x - last.x - (q.vx + last.vx) * 0.5 * FINE, q.y - last.y - (q.vy + last.vy) * 0.5 * FINE, q.z - last.z - (q.vz + last.vz) * 0.5 * FINE));
        r.dv = Math.max(r.dv, Math.hypot(q.vx - last.vx, q.vy - last.vy, q.vz - last.vz));
        r.turn = Math.max(r.turn, Math.abs(wrap(q.h - last.h)) * 57.3);
      }
      last = q;
      if (ride.phase === 'exit') {
        r.ground = Math.min(r.ground, ride.matrix.elements[13] - w.ground.height(q.x, q.z));
        r.gap = Math.min(r.gap, clear(q.x, q.z, 3));
      }
    }
    r.seat = sat;
    r.end = { x: s.com.x, z: s.com.z, h: s.heading, v: s.speed };
    if (g.ride) r.fault = 'never got off';
    keys.go = false;
    if (!miss) return r;
    // Until the lift runs again and the skier stands.
    for (t = 0; t < 45 && (l.drive.rate < 0.99 || s.mode === 'crash'); t += FINE) {
      g.tick(FINE);
      r.slip ||= s.mode === 'crash';
      if (l.loop && l.lift.type !== 'drag_lift')
        for (let k = 0; k < l.loop.count; k++) {
          if (k === l.left && l.leftFor > 0) continue;
          l.loop.at(l.clock + k * l.loop.headway, pose);
          if (Math.abs(pose.y - 3 - s.com.y) < 1.6) r.near = Math.min(r.near, Math.hypot(pose.x - s.com.x, pose.z - s.com.z));
        }
    }
    r.starts = l.drive.rate > 0.98 && s.mode !== 'crash' ? t : -1;
    return r;
  };

  let passed = 0;
  let count = 0;
  try {
    for (let i = 0; i < meta.lifts.length; i++) {
      const l = meta.lifts[i];
      if (only && !`${i} ${l.name}`.includes(only)) continue;
      count++;
      const bad = [];
      why = '';
      const up = travel(i, false);
      if (up.fault) {
        out.push(`FAIL | ${i} ${l.type} ${l.name}: ${up.fault}`);
        continue;
      }
      if (why || up.rate < 0.98) bad.push('ride');

      // Without a key.
      g.input.read = still;
      const from = { ...up.end };
      let slow = -1;
      let slid = 0;
      for (let k = 0; k < 12 / FINE; k++) {
        g.tick(FINE);
        slid = Math.max(slid, Math.hypot(s.com.x - from.x, s.com.z - from.z));
        if (s.speed >= 1) slow = -1;
        else if (slow < 0) slow = Math.hypot(s.com.x - from.x, s.com.z - from.z);
      }
      const idle = why;
      if (idle || slow < 0 || slow > 15) bad.push('b');

      // On to the piste along the planned way, as a player does it: W to push, A and D towards a point ahead.
      const exit = w.lifts.exits[i];
      const { pts } = exit;
      const m = pts.length;
      let time = 0;
      let at = 0;
      let off = Infinity;
      g.input.read = (_dt, c) => {
        still(_dt, c);
        let best = Infinity;
        for (let k = 0; k < m; k += 2) {
          const d = Math.hypot(pts[k] - s.com.x, pts[k + 1] - s.com.z);
          if (d < best) {
            best = d;
            at = k;
          }
        }
        let k = at;
        while (k < m - 2 && Math.hypot(pts[k] - s.com.x, pts[k + 1] - s.com.z) < 3.5) k += 2;
        const a = wrap(Math.atan2(pts[k] - s.com.x, -(pts[k + 1] - s.com.z)) - s.heading);
        c.steer = Math.max(-1, Math.min(1, a * 1.6));
        c.push = s.speed < 2.5;
        c.tuck = c.push ? 1 : 0;
        c.brake = s.speed > 4 ? 0.6 : 0;
      };
      for (; time < 60 && off > 5 && !why; time += FINE) {
        g.tick(FINE);
        off = Math.hypot(pts[m - 2] - s.com.x, pts[m - 1] - s.com.z);
      }
      const walk = why || (off > 5 ? `${off.toFixed(0)} m missing` : '');

      const end = { x: pts[m - 2], z: pts[m - 1], heading: exit.heading };
      const inside = toPiste(end.x, end.z);
      if (inside < 1 && !exit.reason) bad.push('a');
      let { gap } = up;
      for (let k = 12; k < m; k += 2) gap = Math.min(gap, clear(pts[k], pts[k + 1], 6));

      const ski = (seconds) => {
        const r = { sunk: 0, crash: '', went: 0, on: 0 };
        why = '';
        g.sim.reset(end.x, end.z, end.heading, 3);
        const from = { ...s.com };
        for (let k = 0; k < seconds / DT; k++) {
          g.tick(DT);
          if (why) {
            r.crash = `${why} at ${(k * DT).toFixed(1)} s`;
            break;
          }
          r.sunk = Math.max(r.sunk, w.ground.height(s.com.x, s.com.z) + 0.45 - s.com.y);
        }
        r.went = Math.hypot(s.com.x - from.x, s.com.z - from.z);
        r.on = toPiste(s.com.x, s.com.z);
        return r;
      };
      const pilot = exit.piste && guide(exit.piste, end.x, end.z);
      g.input.read = still;
      if (pilot) g.input.read = (_dt, c) => pilot.drive(s, w.ground, c);
      const led = ski(10);
      if (walk || (!exit.reason && (led.crash || led.on < 0))) bad.push('c');
      if (gap < 1 || up.ground < -0.05) bad.push('d');
      if (led.sunk >= 0.1) bad.push('sunk');

      why = '';
      const no = travel(i, true);
      const cabin = ['gondola', 'cable_car', 'funicular'].includes(l.type);
      if (no.fault || no.starts < 0 || no.near < 1 || (!cabin && (no.rate > 0.31 || no.dec < 0.5 || no.dec > 1.25 || (l.type !== 'magic_carpet' && !why)))) bad.push('f');
      const step = Math.max(up.step, no.step);
      const dv = Math.max(up.dv, no.dv);
      const turn = Math.max(up.turn, no.turn);
      if (step > 0.05 || dv > 0.5 || turn > 5) bad.push('e');

      if (!bad.length) passed++;
      const f = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : '-');
      const p = exit.piste;
      out.push(
        `${bad.length ? `FAIL ${bad.join(',')}` : 'ok'} | ${i} ${l.type} ${l.name || '-'}${up.note} | seated after ${f(up.seat)} s, skip to ${f(up.left)} s, off with ${f(up.end.v)} m/s` +
          ` | a) ${f(inside)} m${p ? ` ${p.name || p.ref || p.id} (${p.difficulty})` : ''}${exit.reason ? ` ${exit.reason}` : ''}` +
          ` | b) below 1 m/s after ${f(slow)} m, ${f(slid)} m in 12 s${idle ? `, crash: ${idle}` : ''}` +
          ` | c) ${walk ? `way: ${walk}` : `${f(m / 2, 0)} m way in ${f(time, 0)} s`}, ${pilot ? '' : 'no piste, not steered: '}${f(led.on)} m after ${f(led.went, 0)} m${led.crash ? `, crash: ${led.crash}` : ''}` +
          ` | d) ${f(gap)} m free, above snow ${f(up.ground, 2)} m | e) ${f(step * 100)} cm ${f(dv, 2)} m/s ${f(turn)} deg` +
          ` | f) ${cabin ? 'no switch' : `${f(no.dec, 2)} m/s2, ${why || (no.slip ? 'fall' : 'helped off')}, runs and stands after ${f(no.starts)} s, carrier ${f(no.near)} m`}${no.fault}`,
      );
      await pause();
    }
  } finally {
    g.renderer.render = draw;
    g.input.read = read;
    Sim.crash = crash;
  }
  out.push(`${passed} of ${count} lifts pass`);
  return out.join('\n');
})();
