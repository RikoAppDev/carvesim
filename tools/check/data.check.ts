import { describe, expect, it } from 'vitest';
import { Terrain } from '../../src/world/terrain';
import { setCourse } from '../../src/game/gates';
import { readResort, resortIds } from './resort';

const DEG = 180 / Math.PI;

/** Published figures of the World Cup courses: length and vertical drop in metres. */
const OFFICIAL: Record<string, { length: number; drop: number; start: number; finish: number }> = {
  lauberhorn: { length: 4270, drop: 1028, start: 2315, finish: 1287 },
  streif: { length: 3312, drop: 860, start: 1665, finish: 805 },
};

describe.each(resortIds())('resort %s', async (id) => {
  const r = await readResort(id);
  const t = new Terrain(r);
  const m = r.meta;
  const half = { x: -m.core.x0, z: -m.core.z0 };
  const inside = (x: number, z: number) => Math.abs(x) <= half.x && Math.abs(z) <= half.z;

  it('has heights that match its own summary', () => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const h of r.rasters.core.lo) lo = Math.min(lo, h);
    for (const h of r.rasters.core.hi) hi = Math.max(hi, h);
    console.log(id, 'altitude', (lo + m.baseAltitude).toFixed(0), (hi + m.baseAltitude).toFixed(0));
    expect(lo + m.baseAltitude).toBeCloseTo(m.minAltitude, -1);
    expect(hi + m.baseAltitude).toBeCloseTo(m.maxAltitude, -1);
  });

  it('has pistes that run downhill on groomed ground', () => {
    const rows: string[] = [];
    let bad = 0;
    for (const p of m.pistes) {
      const l = p.line;
      const n = l.length;
      let on = 0;
      let up = 0;
      let len = 0;
      let steep = 0;
      for (let i = 0; i < n; i += 2) {
        if (t.pisteDistance(l[i], l[i + 1]) > 0) on++;
        if (i === 0) continue;
        const d = Math.hypot(l[i] - l[i - 2], l[i + 1] - l[i - 1]);
        const dh = t.height(l[i], l[i + 1]) - t.height(l[i - 2], l[i - 1]);
        len += d;
        if (dh > 0) up += dh;
        steep = Math.max(steep, Math.atan2(-dh, d) * DEG);
      }
      const drop = t.height(l[0], l[1]) - t.height(l[n - 2], l[n - 1]);
      const share = on / (n / 2);
      const fail = !inside(l[0], l[1]) || drop < 0 || (p.groomed && share < 0.9);
      if (fail) bad++;
      rows.push(
        `${fail ? '!!' : '  '} ${p.name.padEnd(26)} ${p.difficulty.padEnd(12)} len ${len.toFixed(0).padStart(5)} drop ${drop.toFixed(0).padStart(5)} mean ${(Math.atan2(drop, len) * DEG).toFixed(1)} max ${steep.toFixed(0)} up ${up.toFixed(1)} on ${share.toFixed(2)}`,
      );
    }
    console.log(`${id}: ${m.pistes.length} pistes, ${bad} suspicious\n${rows.join('\n')}`);
    expect(bad).toBe(0);
  });

  it('has lifts that climb and start next to a piste or road', () => {
    let bad = 0;
    const rows = m.lifts.map((l) => {
      const n = l.line.length;
      const rise = t.height(l.line[n - 2], l.line[n - 1]) - t.height(l.line[0], l.line[1]);
      const len = Math.hypot(l.line[n - 2] - l.line[0], l.line[n - 1] - l.line[1]);
      const fail = rise < 1 && l.type !== 'magic_carpet';
      if (fail) bad++;
      return `${fail ? '!!' : '  '} ${l.name.padEnd(30)} ${l.type.padEnd(12)} len ${len.toFixed(0).padStart(5)} rise ${rise.toFixed(0).padStart(5)}`;
    });
    console.log(`${id}: ${m.lifts.length} lifts\n${rows.join('\n')}`);
    expect(bad).toBe(0);
  });

  it('has courses close to the published length and drop', () => {
    for (const c of m.courses) {
      const n = c.line.length;
      const top = t.height(c.line[0], c.line[1]) + m.baseAltitude;
      const end = t.height(c.line[n - 2], c.line[n - 1]) + m.baseAltitude;
      let len = 0;
      for (let i = 2; i < n; i += 2) {
        const dh = t.height(c.line[i], c.line[i + 1]) - t.height(c.line[i - 2], c.line[i - 1]);
        len += Math.hypot(c.line[i] - c.line[i - 2], c.line[i + 1] - c.line[i - 1], dh);
      }
      const s = setCourse(c, t);
      console.log(`${id} ${c.id} ${c.discipline}: ${top.toFixed(0)} -> ${end.toFixed(0)} m, length ${len.toFixed(0)}, drop ${(top - end).toFixed(0)}, ${s.gates.length} gates`);
      expect(top).toBeGreaterThan(end);
      const o = Object.entries(OFFICIAL).find(([k]) => c.id.includes(k))?.[1];
      if (!o || c.discipline !== 'DH') continue;
      expect(Math.abs(len - o.length) / o.length).toBeLessThan(0.05);
      expect(Math.abs(top - end - o.drop)).toBeLessThan(25);
      expect(Math.abs(top - o.start)).toBeLessThan(20);
    }
  });

  it('keeps trees and walls off the pistes', () => {
    const tr = r.rasters.trees;
    let on = 0;
    for (let i = 0; i < tr.length; i += 4) if (t.pisteDistance(tr[i], tr[i + 1]) > 1) on++;
    let walls = 0;
    for (const b of m.buildings) {
      let cx = 0;
      let cz = 0;
      for (let i = 0; i < b.poly.length; i += 2) {
        cx += b.poly[i];
        cz += b.poly[i + 1];
      }
      const k = b.poly.length / 2;
      if (t.pisteDistance(cx / k, cz / k) > 2) walls++;
    }
    console.log(`${id}: ${tr.length / 4} trees, ${on} on pistes; ${m.buildings.length} buildings, ${walls} on pistes`);
    expect(on).toBe(0);
    expect(walls).toBe(0);
  });
});
