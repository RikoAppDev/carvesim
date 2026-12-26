/** Top view of the track each lesson aims for, fall line pointing down. Orange marks the ski that carries more weight. */

interface Shape {
  /** Sideways amplitude, px. */
  amp: number;
  turns: number;
  /** Degrees between the skis. */
  wedge: number;
  /** Degrees the skis point further into the turn than the path. */
  skid: number;
  /** Track: two cut lines or a brushed band of this width. */
  band: number;
  even?: boolean;
}

const SHAPES: Record<string, Shape> = {
  stance: { amp: 0, turns: 0, wedge: 0, skid: 0, band: 0, even: true },
  wedge: { amp: 0, turns: 0, wedge: 44, skid: 0, band: 44, even: true },
  'wedge-turn': { amp: 40, turns: 1.5, wedge: 34, skid: 6, band: 32 },
  sideslip: { amp: 0, turns: 0, wedge: 0, skid: 0, band: 0 },
  parallel: { amp: 46, turns: 2, wedge: 0, skid: 16, band: 26 },
  carving: { amp: 52, turns: 1.5, wedge: 0, skid: 0, band: 0 },
  tuck: { amp: 30, turns: 0.5, wedge: 0, skid: 0, band: 0, even: true },
  bumps: { amp: 0, turns: 0, wedge: 0, skid: 0, band: 0, even: true },
};

const W = 200;
const TOP = 34;
const LEN = 470;
const SKI = 36;
const GAP = 6.5;

function skiPair(x: number, y: number, deg: number, wedge: number, load: -1 | 0 | 1): string {
  const one = (side: -1 | 1): string => {
    const a = (deg * Math.PI) / 180;
    // tips stay together, tails open
    const off = GAP + (wedge / 44) * 7;
    const cx = x + Math.cos(a) * side * off;
    const cy = y + Math.sin(a) * side * off;
    const hot = load === side;
    return `<g transform="translate(${cx.toFixed(1)} ${cy.toFixed(1)}) rotate(${(deg + side * (wedge / 2)).toFixed(1)})"><path class="${hot ? 'dg-hot' : 'dg-ski'}" d="M-2.700 ${-SKI / 2}V${SKI / 2 - 5}Q0 ${SKI / 2 + 4} 2.700 ${SKI / 2 - 5}V${-SKI / 2}Z"/></g>`;
  };
  return one(-1) + one(1);
}

export function lessonDiagram(id: string, label: string): SVGSVGElement {
  const s = SHAPES[id] ?? SHAPES.stance;
  const mid = W / 2;
  const phase = (t: number): number => t * s.turns * 2 * Math.PI;
  const x = (t: number): number => mid + s.amp * Math.sin(phase(t));
  const y = (t: number): number => TOP + t * LEN;
  /** Rotation of a ski drawn along +y so that it follows the path. */
  const angle = (t: number): number => {
    const e = 0.004;
    const path = (Math.atan2(x(t + e) - x(t - e), y(t + e) - y(t - e)) * 180) / Math.PI;
    return -(path - s.skid * Math.sin(phase(t)));
  };
  const curve = (off: number, from = 0, to = 1): string => {
    const p: string[] = [];
    for (let i = 0; i <= 80; i++) {
      const t = from + ((to - from) * i) / 80;
      const a = (-angle(t) * Math.PI) / 180;
      p.push(`${(x(t) + Math.cos(a) * off).toFixed(1)} ${(y(t) - Math.sin(a) * off).toFixed(1)}`);
    }
    return 'M' + p.join('L');
  };
  let body = '';
  if (id === 'sideslip') {
    body += `<path class="dg-band" style="stroke-width:${SKI}" d="M${mid} ${TOP + 6}V${TOP + 170}"/>`;
    for (const d of [10, 90, 166]) body += skiPair(mid, TOP + d, 90, 0, 1);
    body += `<path class="dg-cut" d="M${mid - GAP} ${TOP + 262}V${TOP + 400}M${mid + GAP} ${TOP + 262}V${TOP + 400}"/>`;
    body += `<path class="dg-band" style="stroke-width:${SKI}" d="M${mid} ${TOP + 408}V${TOP + 455}"/>`;
    body += skiPair(mid, TOP + 290, 0, 0, 0) + skiPair(mid, TOP + 398, 45, 0, 1) + skiPair(mid, TOP + 456, 90, 0, 1);
  } else {
    if (s.band) body += `<path class="dg-band" style="stroke-width:${s.band}" d="${curve(0)}"/>`;
    else if (id === 'bumps') {
      for (const b of [0.14, 0.27, 0.4]) body += `<path class="dg-bump" d="M${mid - 58} ${y(b)}Q${mid} ${y(b) - 20} ${mid + 58} ${y(b)}M${mid - 50} ${y(b) + 9}Q${mid} ${y(b) - 9} ${mid + 50} ${y(b) + 9}"/>`;
      body += `<path class="dg-lip" d="M${mid - 46} ${y(0.6)}H${mid + 46}"/>`;
      body += `<path class="dg-cut" d="${curve(-GAP, 0, 0.6)}${curve(GAP, 0, 0.6)}${curve(-GAP, 0.84)}${curve(GAP, 0.84)}"/>`;
      body += `<path class="dg-air" d="M${mid} ${y(0.62)}V${y(0.82)}"/>`;
    } else body += `<path class="dg-cut" d="${curve(-GAP)}${curve(GAP)}"/>`;
    const n = s.turns >= 2 ? 9 : 7;
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      if (id === 'bumps' && t > 0.6 && t < 0.8) continue;
      const side = Math.sin(phase(t));
      const load = s.even || Math.abs(side) < 0.3 ? 0 : side > 0 ? 1 : -1;
      const wedge = id === 'wedge' ? s.wedge * Math.min(1, t * 1.6) : s.wedge;
      body += skiPair(x(t), y(t), angle(t), wedge, load);
    }
    if (id === 'wedge') body += `<path class="dg-lip" d="M${mid - 52} ${y(1) + 30}H${mid + 52}"/>`;
  }
  const box = document.createElement('div');
  box.innerHTML = `<svg class="diagram" viewBox="0 0 ${W} 552" role="img" aria-label="${label}">${body}</svg>`;
  return box.firstElementChild as SVGSVGElement;
}

/** True when the drawing shows one ski carrying more weight. */
export function showsLoad(id: string): boolean {
  return !(SHAPES[id]?.even ?? true);
}
