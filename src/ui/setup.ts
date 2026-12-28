import type { StageMove } from '../core/ui';
import { joints, shoot, stand, type Arm, type Lens, type Stand } from '../motion/figure';
import { drawFigure } from './pose';
import { C, FONT } from './theme';

/* Drawings for the player in front of the camera, in the manner of the blue information boards at a lift station. */

const RAD = Math.PI / 180;
const LENS: Lens = { height: 1, tilt: 0, view: 43 * RAD, aspect: 1 };
const at = new Float64Array(99);
const seen = new Float32Array(33 * 6);
const flat = new Float32Array(99);

/** Draws somebody who stands with the feet at `x`, `floor` and is `tall` pixels high. */
function person(ctx: CanvasRenderingContext2D, s: Stand, x: number, floor: number, tall: number, gear: 'skis' | 'none'): void {
  joints(s, undefined, at);
  shoot(at, LENS, seen);
  for (let i = 0; i < 33; i++) {
    flat[i * 3] = 1 - seen[i * 6];
    flat[i * 3 + 1] = seen[i * 6 + 1];
    flat[i * 3 + 2] = 1;
  }
  /* One metre at the distance of the person in shares of the picture. */
  const m = 0.5 / Math.tan(LENS.view / 2) / s.z;
  const k = tall / (1.8 * m);
  drawFigure(ctx, flat, x - 0.5 * k, floor - (0.5 + m) * k, k, k, gear);
}

const ease = (t: number): number => {
  const k = Math.max(0, Math.min(1, t));
  return k * k * (3 - 2 * k);
};
const arm = (out: number, front: number, bend: number): Arm => ({ out, front, bend });
const between = (a: Arm, b: Arm, k: number): Arm => arm(a.out + (b.out - a.out) * k, a.front + (b.front - a.front) * k, a.bend + (b.bend - a.bend) * k);
const REST = arm(0.28, 0.25, 0.9);

/** How a move looks when it is done well, `t` seconds after it was asked for. It repeats. */
export function moveAt(m: StageMove | 'stand' | 'hand', t: number): Stand {
  const u = t % 2.6;
  const k = ease(u / 0.45) - ease((u - 1.5) / 0.45);
  const both = (a: Arm): Partial<Stand> => ({ left: a, right: a });
  switch (m) {
    case 'left':
    case 'right': {
      const s = m === 'left' ? -1 : 1;
      return stand({ lean: s * 15 * RAD * k, side: s * 5 * RAD * k, crouch: 0.05 + 0.05 * k, pitch: 0.1 });
    }
    case 'crouch':
      return stand({ crouch: 0.42 * k, pitch: 1.05 * k, ...both(between(REST, arm(0.12, 1.1, 1.3), k)) });
    case 'plough':
      return stand({ feet: 0.26 + 0.6 * k, heels: 0.62 * k, crouch: 0.03 + 0.09 * k, pitch: 0.12 * k });
    case 'stop':
      return stand({ yaw: 64 * RAD * k, twist: -20 * RAD * k, crouch: 0.03 + 0.2 * k, pitch: 0.2 * k });
    case 'spread':
      return stand(both(between(REST, arm(1.5, 0, 0.05), k)));
    case 'push': {
      const q = t % 1.5;
      const up = ease(q / 0.45) - ease((q - 0.65) / 0.35);
      return stand({ ...both(between(arm(0.15, -0.55, 0.15), arm(0.25, 1.3, 1.2), up)), pitch: 0.55 * (1 - up), crouch: 0.12 * (1 - up) });
    }
    case 'hand':
      return stand({ right: between(REST, arm(2.75, 0.2, 0.15), k) });
    default:
      return stand();
  }
}

/** The blue board with its thin white frame. */
function sheet(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = C.blue;
  ctx.fillRect(0, 0, w, h);
  const e = Math.round(Math.min(w, h) * 0.018);
  ctx.strokeStyle = C.white;
  ctx.lineWidth = Math.max(2, e * 0.4);
  ctx.strokeRect(e, e, w - 2 * e, h - 2 * e);
}

/** The next move, shown by a drawn skier. */
export function drawMove(ctx: CanvasRenderingContext2D, w: number, h: number, m: StageMove | 'hand', t: number): void {
  sheet(ctx, w, h);
  const wide = m === 'plough' || m === 'spread' ? 0.62 : 0.7;
  person(ctx, moveAt(m, t), w / 2, h * 0.84, Math.min(h * 0.7, w * wide * 1.15), 'skis');
}

export interface SetupLook {
  /** Advice that is being shown: its part of the drawing lights up. */
  hot: string;
  /** Feet belong to the control. */
  whole: boolean;
  /** Seconds, for the arrows that move. */
  t: number;
  /** Words beside the numbers, for somebody who reads this at the computer. */
  words: { upright: string; table: string; far: string; room: string } | null;
  far: string;
  tableHeight: string;
}

/** Side view of the place: table, upright screen, what the camera sees, and how far away the player stands. */
export function drawSetup(ctx: CanvasRenderingContext2D, w: number, h: number, o: SetupLook): void {
  sheet(ctx, w, h);
  const { hot, whole, words } = o;
  const tilt = hot === 'tilt_front' || hot === 'tilt_back';
  const dist = hot === 'nobody' || hot === 'back' || hot === 'closer';
  const side = hot === 'left' || hot === 'right';
  /* Not to scale along the floor: the person would become too small to be read. */
  const stand = whole ? 2.12 : 1.6;
  const below = words ? 0.8 : 0.66;
  const k = Math.min((w * 0.9) / 2.95, (h * 0.9) / (1.9 + below));
  const x0 = (w - 2.75 * k) / 2;
  const floor = (h - (1.9 + below) * k) / 2 + 1.9 * k;
  const X = (m: number): number => x0 + m * k;
  const Y = (m: number): number => floor - m * k;
  const line = Math.max(3, k * 0.022);
  const big = k * 0.34;
  const pulse = 0.5 + 0.5 * Math.sin(o.t * 5);
  const lit = (on: boolean): string => (on ? C.orange : C.white);
  ctx.lineCap = ctx.lineJoin = 'round';

  /* What the camera sees. */
  const hinge = 0.42, table = 0.72, cam = 1.16;
  const x1 = stand + 0.46;
  const slope = (y: number): number => cam + ((y - cam) * (x1 - hinge)) / (stand - hinge);
  ctx.fillStyle = 'rgb(255 255 255 / 0.16)';
  ctx.save();
  ctx.beginPath();
  ctx.rect(h * 0.03, h * 0.03, w - h * 0.06, h * 0.94);
  ctx.clip();
  ctx.beginPath();
  ctx.moveTo(X(hinge), Y(cam));
  ctx.lineTo(X(x1), Y(slope(1.95)));
  ctx.lineTo(X(x1), Y(whole ? Math.max(0, slope(-0.02)) : slope(0.72)));
  if (whole) ctx.lineTo(X(stand), floor);
  ctx.fill();
  ctx.restore();

  ctx.strokeStyle = C.white;
  ctx.lineWidth = line;
  ctx.beginPath();
  ctx.moveTo(X(-0.12), floor);
  ctx.lineTo(X(2.87), floor);
  ctx.stroke();

  /* Free floor around the player. */
  ctx.strokeStyle = lit(side);
  ctx.lineWidth = line * 0.9;
  ctx.setLineDash([k * 0.05, k * 0.06]);
  ctx.beginPath();
  ctx.ellipse(X(stand), floor, k * 0.52, k * 0.11, 0, 0, 7);
  ctx.stroke();
  ctx.setLineDash([]);

  /* Table. */
  ctx.fillStyle = lit(hot === 'table');
  ctx.fillRect(X(-0.08), Y(table), 0.92 * k, k * 0.055);
  ctx.fillRect(X(0), Y(table), k * 0.05, table * k);
  ctx.fillRect(X(0.72), Y(table), k * 0.05, table * k);

  /* Laptop: the keyboard lies towards the player, the screen stands upright. */
  const wrong = hot === 'tilt_front' ? 0.3 + 0.3 * pulse : hot === 'tilt_back' ? -0.3 * pulse : 0;
  ctx.strokeStyle = lit(tilt);
  ctx.lineWidth = k * 0.05;
  ctx.beginPath();
  ctx.moveTo(X(0.8), Y(table + 0.03));
  ctx.lineTo(X(hinge), Y(table + 0.03));
  const top = tilt ? wrong - 0.3 : 0;
  const tx = hinge + 0.4 * Math.sin(top), ty = table + 0.03 + 0.4 * Math.cos(top);
  ctx.lineTo(X(tx), Y(ty));
  ctx.stroke();
  ctx.fillStyle = C.orange;
  ctx.beginPath();
  ctx.arc(X(tx + 0.03), Y(ty - 0.02), k * 0.035, 0, 7);
  ctx.fill();
  /* Right angle between keyboard and screen. */
  if (!tilt) {
    ctx.strokeStyle = C.white;
    ctx.lineWidth = line * 0.8;
    ctx.strokeRect(X(hinge + 0.04), Y(table + 0.17), k * 0.1, k * 0.1);
  }

  person(ctx, moveAt('stand', 0), X(stand), floor + k * 0.02, 1.72 * k, 'none');
  if (!whole) {
    /* The legs do not count. */
    ctx.fillStyle = 'rgb(10 86 163 / 0.72)';
    ctx.fillRect(X(stand - 0.45), Y(0.78), k * 0.9, k * 0.75);
  }

  const arrow = (ax: number, ay: number, bx: number, by: number, colour: string, heads = 2): void => {
    const a = Math.atan2(by - ay, bx - ax), r = k * 0.075;
    ctx.strokeStyle = colour;
    ctx.lineWidth = line * 1.2;
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    for (const [x, y, q] of [[bx, by, a + Math.PI], [ax, ay, a]].slice(0, heads)) {
      ctx.moveTo(x + Math.cos(q - 0.6) * r, y + Math.sin(q - 0.6) * r);
      ctx.lineTo(x, y);
      ctx.lineTo(x + Math.cos(q + 0.6) * r, y + Math.sin(q + 0.6) * r);
    }
    ctx.stroke();
  };
  const text = (s: string, x: number, y: number, size: number, colour: string, align: CanvasTextAlign = 'center', weight = 750): void => {
    ctx.font = `${weight} ${size}px ${FONT}`;
    ctx.textAlign = align;
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = colour;
    ctx.fillText(s, x, y);
  };

  const dim = floor + k * 0.23;
  arrow(X(hinge), dim, X(stand), dim, lit(dist));
  text(o.far, X((hinge + stand) / 2), dim + big * 1.02, big, lit(dist));
  arrow(X(0.95), Y(0.02), X(0.95), Y(table), lit(hot === 'table'));
  text(o.tableHeight, X(1.03), Y(0.28), big * 0.8, lit(hot === 'table'), 'left');
  if (hot === 'back') arrow(X(stand + 0.3), Y(1.2), X(stand + 0.62 + 0.1 * pulse), Y(1.2), C.orange, 1);
  if (hot === 'closer') arrow(X(stand - 0.3), Y(1.2), X(stand - 0.62 - 0.1 * pulse), Y(1.2), C.orange, 1);
  if (tilt) {
    const s = hot === 'tilt_front' ? 1 : -1;
    ctx.strokeStyle = C.orange;
    arrow(X(hinge - 0.1 * s), Y(1.4), X(hinge + (0.2 + 0.05 * pulse) * s), Y(1.4 - 0.03), C.orange, 1);
  }
  if (!words) return;
  const small = Math.max(17, k * 0.095);
  text(words.upright, X(hinge + 0.02), Y(1.32), small, C.white, 'center', 650);
  text(words.table, X(1.03), Y(0.15), small, C.white, 'left', 600);
  text(words.far, X((hinge + stand) / 2), dim + big * 1.02 + small * 1.25, small, C.white, 'center', 600);
  text(words.room, X(stand), Y(1.86), small, C.white, 'center', 600);
}

const pole = (ctx: CanvasRenderingContext2D, x: number, y0: number, y1: number, r: number, good: boolean): void => {
  ctx.lineCap = 'round';
  for (const [from, to, width, colour] of [
    [y0, y1, r * 2 + 6, C.white],
    [y0 + (y1 - y0) * 0.42, y1, r * 2, C.ink],
    [y0, y0 + (y1 - y0) * 0.42, r * 2, good ? '#2fa75c' : C.orange],
  ] as const) {
    ctx.strokeStyle = colour;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(x, from);
    ctx.lineTo(x, to);
    ctx.stroke();
  }
};

/** Two piste poles in the picture of the camera: the player belongs between them. */
export function drawGate(ctx: CanvasRenderingContext2D, w: number, h: number, good: boolean): void {
  const at = w > h ? 0.2 : 0.1;
  const r = h * 0.008;
  pole(ctx, w * at, h * 0.3, h * 0.97, r, good);
  pole(ctx, w * (1 - at), h * 0.3, h * 0.97, r, good);
}
