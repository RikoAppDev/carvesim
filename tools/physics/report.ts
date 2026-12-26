/* Prints the acceptance numbers. Argument: any of a b c d (default all). */
import { carve, plough, stop, terminal } from './lab';

const want = process.argv[2] ?? 'abcd';
const f = (v: number, n = 2) => v.toFixed(n);

if (want.includes('a')) {
  for (const slope of [10, 20, 30])
    for (const tuck of [0, 1]) {
      const r = terminal(slope, tuck);
      console.log(`a slope ${slope} tuck ${tuck}: ${f(r.speed * 3.6, 1)} km/h, theory ${f(r.theory * 3.6, 1)} (${f(r.error * 100, 1)} %), CdA ${f(r.cda, 3)}, mu ${f(r.mu, 4)} (snow ${f(r.muKin, 4)}) ${r.mode}`);
    }
}
if (want.includes('b')) {
  for (const [ski, edge, lean] of [
    ['allmountain', 30, 24], ['allmountain', 45, 38], ['allmountain', 60, 52],
    ['giant', 30, 24], ['giant', 45, 38], ['giant', 60, 52], ['slalom', 60, 52],
  ] as const) {
    const r = carve(ski, edge, lean);
    console.log(`b ${ski} edge ${f(r.edge, 1)}: R ${f(r.radius)} m, theory ${f(r.theory)} (${f(r.error * 100, 1)} %), lean ${f(r.lean, 1)} vs ${f(r.leanTheory, 1)}, skid ${f(r.skid)}, ${f(r.speed * 3.6, 1)} km/h ${r.mode}`);
  }
}
if (want.includes('c')) {
  for (const hard of [0, 0.35, 0.7, 1]) {
    const r = stop(hard);
    console.log(`c hardness ${hard}: ${f(r.distance, 1)} m, ${f(r.time)} s, ${f(r.decel)} m/s2, edge ${f(r.maxEdge, 0)}, end ${f(r.end)} ${r.mode} ${r.reason}`);
  }
}
if (want.includes('d')) {
  for (const slope of [5, 9, 12]) {
    const r = plough(slope);
    console.log(`d slope ${slope}: ${f(r.speed, 1)} km/h ${r.mode}`);
  }
}
