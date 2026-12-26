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
      out.push(`${c.id}: nearest tower ${least(w.lifts.solids, 0)} m, snow gun ${least(w.props.solids, 0)} m, course building ${least(w.props.courseSolids, 25)} m, tree ${tree.toFixed(1)} m`);
      await pause();
    }
  if (!parts.includes('lifts')) return out.join('\n');

  /*
   * Every lift: board, sit, ride out at the top as in the game, then ski off twice: without a key and along the piste.
   *  a) the way out ends at least 1 m inside a piste, or the lift says why it cannot
   *  b) 10 s without a key: no crash and no tree within 1.5 m of the track, or 40 m of free way ahead
   *  c) 10 s of steering along the piste: still on it
   *  d) the way out keeps 1 m from everything solid and stays above the snow
   *  e) the skier passes from the ride to the physics without a jump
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
  const freeAhead = (x, z, h) => {
    let d = 0;
    while (d < 80 && !w.obstacles.query(x + Math.sin(h) * d, z - Math.cos(h) * d, 1.5)) d += 0.5;
    return d;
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
  let passed = 0;
  let count = 0;
  try {
    for (let i = 0; i < meta.lifts.length; i++) {
      const l = meta.lifts[i];
      if (only && !`${i} ${l.name}`.includes(only)) continue;
      count++;
      g.input.read = read;
      g.begin({ ...g.request, mode: 'free', spawn: 0, opponents: 0, traffic: 0, ski: 'allmountain' });
      const at = w.lifts.boarding(i);
      g.teleport(at.x, at.z);
      g.tick(DT);
      const n = w.lifts.nearest(g.sim.state.com.x, g.sim.state.com.z);
      g.interact();
      let ride = g.ride;
      if (!ride) {
        out.push(`FAIL | ${i} ${l.type} ${l.name}: cannot board, nearest ${n ? n.index : 'none'}`);
        continue;
      }
      let sat = -1;
      for (let k = 0; k < 150; k++) {
        g.tick(DT);
        if (ride.seated && sat < 0) sat = k * DT;
      }
      let note = '';
      if (ride.lift.id !== l.id) {
        // Another lift boards at the same place: look at this one directly.
        note = ` (its place boards ${ride.lift.name || 'another lift'})`;
        ride = g.ride = w.lifts.board(i);
      }
      while (ride.phase !== 'exit') ride.update(0.25);

      const bad = [];
      const s = g.sim.state;
      const end = ride.exit;
      const FINE = 1 / 60;
      let ground = Infinity;
      let gap = Infinity;
      let where = 0;
      let turn = 0;
      let time = 0;
      let way = 0;
      let last = null;
      let com = null;
      while (g.ride && time < 60) {
        // Where the body would be after the next step if nothing changed.
        com = { x: s.com.x + s.vel.x * FINE, y: s.com.y + s.vel.y * FINE, z: s.com.z + s.vel.z * FINE };
        g.tick(FINE);
        time += FINE;
        const e = ride.matrix.elements;
        const p = { x: e[12], y: e[13], z: e[14], h: Math.atan2(-e[8], e[10]) };
        if (last) {
          const step = Math.hypot(p.x - last.x, p.z - last.z);
          way += step;
          if (way > 3 && step > 5e-3) turn = Math.max(turn, Math.abs(wrap(p.h - last.h)) / step);
        }
        ground = Math.min(ground, p.y - w.ground.height(p.x, p.z));
        const c = clear(p.x, p.z, 6);
        if (c < gap) {
          gap = c;
          where = way;
        }
        last = p;
      }
      const jump = Math.hypot(s.com.x - com.x, s.com.y - com.y, s.com.z - com.z);
      const swing = Math.abs(wrap(s.heading - last.h)) * 57.3;
      const exit = w.lifts.exits?.[i];

      const inside = toPiste(end.x, end.z);
      if (inside < 1 && !exit?.reason) bad.push('a');

      const local = [];
      for (let k = 0; k < trees.length; k += 4) if (Math.abs(trees[k] - end.x) < 220 && Math.abs(trees[k + 1] - end.z) < 220) local.push(trees[k], trees[k + 1]);
      const ski = (seconds) => {
        const r = { tree: Infinity, sunk: 0, crash: '', went: 0, on: 0, top: 0 };
        why = '';
        g.sim.reset(end.x, end.z, end.heading, 3);
        const from = { ...s.com };
        for (let k = 0; k < seconds / DT; k++) {
          g.tick(DT);
          if (why) {
            r.crash = `${why} at ${(k * DT).toFixed(1)} s`;
            break;
          }
          for (let q = 0; q < local.length; q += 2) r.tree = Math.min(r.tree, Math.hypot(local[q] - s.com.x, local[q + 1] - s.com.z));
          r.sunk = Math.max(r.sunk, w.ground.height(s.com.x, s.com.z) + 0.45 - s.com.y);
          r.top = Math.max(r.top, s.speed);
        }
        r.went = Math.hypot(s.com.x - from.x, s.com.z - from.z);
        r.on = toPiste(s.com.x, s.com.z);
        return r;
      };
      g.input.read = (_dt, c) => {
        c.steer = c.brake = c.wedge = c.tuck = c.airYaw = c.airPitch = 0;
        c.jump = c.push = false;
      };
      const idle = ski(10);
      const ahead = freeAhead(end.x, end.z, end.heading);
      if ((idle.crash || idle.tree < 1.5) && ahead < 40) bad.push('b');
      const pilot = exit?.piste && guide(exit.piste, end.x, end.z);
      if (pilot) g.input.read = (_dt, c) => pilot.drive(s, w.ground, c);
      const led = ski(10);
      if (!exit?.reason && (led.crash || led.on < 0)) bad.push('c');
      if (gap < 1 || ground < -0.01) bad.push('d');
      if (jump > 0.1 || swing > 5) bad.push('e');
      if (sat < 0 || sat >= 3.3 || Math.max(idle.sunk, led.sunk) >= 0.1) bad.push('ride');
      if (!bad.length) passed++;
      const f = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : '-');
      const p = exit?.piste;
      out.push(
        `${bad.length ? `FAIL ${bad.join(',')}` : 'ok'} | ${i} ${l.type} ${l.name || '-'}${note} | out ${f(way, 0)} m in ${f(time)} s, tightest turn ${turn > 1e-3 ? f(1 / turn, 0) : '-'} m, nearest solid ${f(gap)} m at ${f(where, 0)} m` +
          ` | a) ${f(inside)} m${p ? ` ${p.name || p.ref || p.id} (${p.difficulty})` : ''}${exit?.reason ? ` ${exit.reason}` : ''}` +
          ` | b) tree ${f(idle.tree)} m, free ahead ${f(ahead, 0)} m, went ${f(idle.went, 0)} m, ${f(idle.top * 3.6, 0)} km/h${idle.crash ? `, crash: ${idle.crash}` : ''}` +
          ` | c) ${pilot ? '' : 'no piste, not steered: '}${f(led.on)} m after ${f(led.went, 0)} m${led.crash ? `, crash: ${led.crash}` : ''}` +
          ` | d) above snow ${f(ground, 2)} m | e) ${f(jump, 2)} m ${f(swing)} deg | seated ${f(sat)} s, sunk ${f(Math.max(idle.sunk, led.sunk), 2)} m`,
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
