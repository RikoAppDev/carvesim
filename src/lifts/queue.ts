import { hypot2 } from './hypot';
import { fileOf, LAG, PACE, placeOf, openFrom, SLOW_DOWN, SPEED_UP, timeLeft, walkTime, wayAt, wayLength, type Corral, type Spot } from './corral';
import { SKI_BACK, SKI_FRONT, type People, type Person } from './people';

/** What the player wants while he stands in line. */
export interface LiftControl {
  go: boolean;
  /** Pressed in this frame. */
  left: boolean;
  right: boolean;
  /** The skier does everything by himself. */
  auto: boolean;
  /** The player wants to leave the line. */
  out: boolean;
}

/** Clock of the lift at the queue. */
export interface Service {
  /** Lift clock and the clock time at which arrival 0 is at the loading place, seconds. */
  clock: number;
  first: number;
  /** Speed of a carrier at the loading place, m/s. */
  slow: number;
  /** Time in which the lift comes to a stop, seconds. */
  stopTime: number;
  /** Seconds for which a waiting cabin stays before it leaves; 0 for carriers that never stand still. */
  dwell: number;
}

/** What the player hears while he waits, as keys of the interface texts. */
export type Say = (key: 'full' | 'rail' | 'closed') => void;

const WALK = 1.15;
const HURRY = 2.6;
/** Seconds without a key after which the player moves on with the others. */
const PATIENCE = 3;
/** Seconds for which the player looks for a gap in the lane beside him. */
const WISH = 3.2;
/** Farthest that he moves along the lane while he changes it, metres. */
const ALONG = 0.28;
/** Two people in a lane are at least this far from each other on skis and on foot, metres: while somebody steps in, and after it. */
const CLOSE = [SKI_FRONT + SKI_BACK + 0.04, 0.6];
const EASY = [SKI_FRONT + SKI_BACK + 0.1, 0.64];
/** Farthest that people move back to let somebody in, metres. */
const YIELD = 1;

const near = (v: number, to: number, step: number) => (v < to ? Math.min(to, v + step) : Math.max(to, v - step));

/** People in front of one lift: lanes, gates, the way to the carrier. Everything runs in the frame of the station. */
export class StationQueue {
  readonly lanes: Person[][];
  /** People between the gates and the carrier. */
  readonly going: Person[] = [];
  /** How many people should stand in line now. */
  target = 0;
  /** The attendant has opened the fast lane. */
  open = false;
  /** Part of the seats that are taken when nobody has to wait. */
  load = 0.4;
  readonly control: LiftControl = { go: false, left: false, right: false, auto: false, out: false };
  /** The gate in front of the player is open. */
  gate = false;
  /** Rows in front of the player. */
  ahead = 0;
  player: Person | null = null;
  /** How far the arrival of the player is late, seconds; the lift is slowed down for him. */
  late = 0;
  /** Direction and length of the way on which people arrive behind the lanes. */
  readonly spur = { a: 0, b: 0, len: 0 };
  /** Boarded so far, for statistics. */
  boarded = 0;
  /** How far the barrier of every lane is open, 0..1. */
  readonly lamps: Float32Array;

  private readonly rear: number;
  /** Lanes from the middle outwards. */
  private readonly order: number[];
  /** Last arrival that was given away, per seat. */
  private readonly given: number[];
  /** For cabins: arrival that is being filled, people in it, and the next time at which its door is free. */
  private filling = -1e9;
  private inside = 0;
  /** The same without the player. */
  private others = 0;
  private readonly doorFree = [0, 0];
  private now = 0;
  private arrive = 0;
  /** People further back in the line look up later; where carriers come seldom they have the time. */
  private readonly slack: number;
  private seed = 1;
  private quiet = 0;
  private hush = 0;
  /** Direction in which the player wants to change the lane, for how many seconds still, and where he stood when he asked. */
  private wish = 0;
  private wait = 0;
  private asked = 0;
  /** Where a player is who still glides in: distance to the gates, and place along the line. */
  height = Infinity;
  column = 0;
  private readonly spot: Spot = { a: 0, b: 0, ha: 0, hb: -1 };

  constructor(
    readonly c: Corral,
    private readonly service: Service,
    private readonly people: People,
    private readonly say: Say,
    seed: number,
  ) {
    this.lanes = c.gates.map(() => []);
    this.lamps = new Float32Array(c.gates.length);
    this.rear = (c.rows - 1) * c.pitch + 0.6;
    this.given = c.places.map(() => -1e9);
    this.order = c.gates.map((_, k) => k).sort((a, b) => Math.abs(a - (c.gates.length - 1) / 2) - Math.abs(b - (c.gates.length - 1) / 2) || a - b);
    this.spur.a = -c.ua;
    this.spur.b = -c.ub;
    this.seed = seed;
    this.slack = c.foot ? 1 : Math.max(1, Math.min(3.2, (c.period - 2.4) * 0.65));
  }

  get count(): number {
    let n = 0;
    for (let k = 0; k < this.lanes.length; k++) if (k !== this.c.fast) n += this.lanes[k].length;
    return n;
  }

  private random(): number {
    const f = Math.sin(this.seed++ * 12.9898) * 43758.5453;
    return f - Math.floor(f);
  }

  /** Lift seconds until arrival `n` is at the loading place. */
  tau(n: number): number {
    return this.service.first + n * this.c.period - this.service.clock;
  }

  /** The next arrival that comes in `wait` seconds or later. */
  next(wait: number): number {
    return Math.ceil((this.service.clock + wait - this.service.first) / this.c.period - 1e-9);
  }

  /* -------------------------------------------------------------- people */

  /** Puts people in line at once: when a station comes into view, it has been running for a long time already. */
  fill(n: number): void {
    const { c } = this;
    const lanes = c.fast >= 0 ? c.gates.length - 1 : c.gates.length;
    for (let i = 0; i < n; i++) {
      const p = this.join(i % lanes, Math.floor(i / lanes) * c.pitch);
      if (!p) return;
    }
  }

  private join(lane: number, u: number): Person | null {
    const p = this.people.take(this.c.kind, this.c.foot, this.seed++);
    if (!p) return null;
    p.lane = lane;
    p.u = u;
    this.lanes[lane].push(p);
    return p;
  }

  /** Lane with the fewest people. */
  shortest(): number {
    let best = 0;
    const n = this.c.fast >= 0 ? this.lanes.length - 1 : this.lanes.length;
    for (let k = 1; k < n; k++) if (this.lanes[k].length < this.lanes[best].length) best = k;
    return best;
  }

  /** Metres from the gate at which somebody gets in line who is `from` metres away from it now. */
  tail(lane: number, from = Infinity): number {
    const i = this.slot(lane, from);
    return i ? this.lanes[lane][i - 1].u + this.c.pitch : 0;
  }

  /** His index in the lane. Whoever still glides in from farther away comes after him, and nobody who stands has to make room. */
  private slot(lane: number, from: number): number {
    const l = this.lanes[lane];
    const { pitch } = this.c;
    let i = 0;
    while (i < l.length && (l[i].u <= from + 0.3 || (l[i].v < 0.5 && l[i].u < (i ? l[i - 1].u : -pitch) + 2 * pitch))) i++;
    return i;
  }

  /** The player gets in line. `speed`: his speed towards the gate, `from`: his distance to it. */
  enter(p: Person, lane: number, u: number, side: number, speed: number, from = Infinity): void {
    p.player = true;
    p.stage = 'line';
    p.along = p.react = 0;
    p.s.lift.look = 0;
    p.lane = lane;
    p.u = Math.max(u, this.tail(lane, from));
    p.side = side;
    p.v = speed;
    p.sway = p.turned = 0;
    this.lanes[lane].splice(this.slot(lane, from), 0, p);
    this.player = p;
    this.gate = false;
    this.quiet = 0;
    this.wish = this.wait = 0;
    this.height = Infinity;
    p.sidling = p.old = -1;
  }

  /** Takes the player straight to the loading place, for the arrival after the next few seconds. */
  jump(): void {
    const p = this.player;
    if (!p || p.stage === 'seat') return;
    const { c } = this;
    this.drop(p);
    const n = this.next(c.foot ? 3 - this.stay : 2);
    const place = placeOf(c, p.lane);
    // Somebody who is on the way to this seat steps back in favour of the player.
    for (let i = this.going.length - 1; i >= 0; i--) {
      const q = this.going[i];
      if (q.player || q.arrival < n || (!c.foot && q.place !== place)) continue;
      this.people.release(q);
      this.going.splice(i, 1);
    }
    p.stage = 'go';
    p.s.lift.phase = 'board';
    p.arrival = n;
    p.place = place;
    p.door = c.foot && !this.service.dwell ? Math.max(0, -this.tau(n)) * this.service.slow : 0;
    p.side = 0;
    p.sidling = p.old = -1;
    p.s.gait.kind = 'none';
    p.len = wayLength(c, p.lane, place, p.door);
    p.along = p.len;
    p.v = 0;
    this.given[place] = Math.max(this.given[place], n);
    if (c.foot) {
      if (n !== this.filling) this.inside = this.others = 0;
      this.filling = n;
      this.inside++;
    }
    this.going.push(p);
    this.gate = false;
  }

  /** After the clock of the lift has been set: nobody is on the way to a carrier of the time before. */
  resume(): void {
    for (const p of this.going) if (!p.player) this.people.release(p);
    this.going.length = 0;
    this.inside = this.others = 0;
    this.filling = this.next(-this.service.dwell);
    this.given.fill(this.next(0) - 1);
    this.doorFree.fill(0);
  }

  /** The last arrival into which nobody can get any more. */
  get closed(): number {
    return this.next(this.c.foot ? -this.stay : 0) - 1;
  }

  /** Seconds for which people can get into a cabin. */
  private get stay(): number {
    return this.service.dwell ? this.service.dwell - 4 : Math.min(11, this.c.period - 2.5, Math.max(7.5, this.c.seats * 0.45 + 0.2));
  }

  /** Forgets the player, for example after a jump to another place. */
  leave(): void {
    if (this.player) this.drop(this.player);
    this.player = null;
    this.gate = false;
    this.late = 0;
  }

  private drop(p: Person): void {
    for (const l of this.lanes) {
      const i = l.indexOf(p);
      if (i >= 0) l.splice(i, 1);
    }
    const i = this.going.indexOf(p);
    if (i >= 0) this.going.splice(i, 1);
  }

  clear(): void {
    for (const l of this.lanes) {
      for (const p of l) if (!p.player) this.people.release(p);
      l.length = 0;
    }
    for (const p of this.going) if (!p.player) this.people.release(p);
    this.going.length = 0;
    this.leave();
  }

  /* ---------------------------------------------------------------- step */

  /** `hidden(a, b)`: nobody would see a person appear at this place. */
  step(dt: number, hidden: (a: number, b: number) => boolean): void {
    this.now += dt;
    this.hush = Math.max(0, this.hush - dt);
    for (let k = 0; k < this.lamps.length; k++) this.lamps[k] = Math.max(0, this.lamps[k] - dt);
    if (this.gate && this.player) this.lamps[this.player.lane] = Math.max(0.4, this.lamps[this.player.lane]);
    this.arrivals(dt, hidden);
    this.gates();
    for (let k = 0; k < this.lanes.length; k++) this.lane(k, dt);
    if (this.player?.stage === 'line' && !this.player.hold) this.lead(this.player, dt);
    this.late = 0;
    for (const p of this.going) this.walk(p, dt);
  }

  private arrivals(dt: number, hidden: (a: number, b: number) => boolean): void {
    const { c } = this;
    this.arrive -= dt;
    if (this.arrive > 0) return;
    this.arrive = 0.25 + this.random() * 0.5;
    if (this.count >= Math.min(this.target, c.room)) return;
    const lane = this.shortest();
    const l = this.lanes[lane];
    if (l.length >= c.rows) return;
    const last = l.length ? l[l.length - 1].u : 0;
    // From far away on skis, or out of sight right behind the others.
    for (const u of [this.rear + this.spur.len, this.rear + this.spur.len * 0.5, this.tail(lane)]) {
      if (u < last + c.pitch - 1e-6) continue;
      this.at(lane, u, this.spot);
      if (!hidden(this.spot.a, this.spot.b)) continue;
      const p = this.join(lane, u);
      if (p) p.v = u > this.rear ? 2 : 0;
      return;
    }
  }

  /** Lets people through the gates when they fit to a carrier. */
  private gates(): void {
    const { c } = this;
    this.gate = false;
    if (c.foot) return this.doors();
    for (let i = 0; i < this.lanes.length; i++) {
      // The fast lane has the first choice.
      const lane = c.fast >= 0 ? (i === 0 ? c.fast : i - 1) : i;
      const p = this.lanes[lane][0];
      // Onto a belt people walk without a stop at the gate.
      if (!p || p.hold || p.u > (c.ua ? 1.1 : 0.14) || Math.abs(p.side) > 0.1) continue;
      const place = placeOf(c, lane);
      const len = wayLength(c, lane, place);
      const need = walkTime(len + (c.ua ? p.u : 0)) + c.ready + (c.ua ? 0 : LAG * (this.lanes.length - 1 - lane));
      const slack = p.player && !c.ua ? Math.min(1.7, 0.15 + c.ready * 0.5) : 0.15;
      const n = Math.max(this.next(need - slack), this.given[place] + 1);
      if (this.tau(n) > need) continue;
      if (p.player) {
        this.gate = true;
        if (!this.wants()) continue;
      }
      this.given[place] = n;
      this.send(p, n, place, len, 0);
    }
  }

  /** Cabins: one after the other through the door while it is open. */
  private doors(): void {
    const { c, service, stay } = this;
    for (const lane of this.order) {
      const p = this.lanes[lane][0];
      if (!p || p.hold || p.u > 0.14 || Math.abs(p.side) > 0.1) continue;
      // The first cabin with a free place whose door can still be reached.
      let len = wayLength(c, lane, 0);
      let n = Math.max(this.filling, Math.ceil((service.clock + walkTime(len) - stay - service.first) / c.period - 1e-9));
      if (n === this.filling && (this.inside >= c.seats || (!p.player && this.others >= c.spots))) n++;
      const t = this.tau(n);
      // The door moves on while people walk to it.
      let door = 0;
      for (let k = 0; k < 3 && !service.dwell; k++) {
        door = Math.max(0, walkTime(len) - t) * service.slow;
        len = wayLength(c, lane, 0, door);
      }
      const reach = walkTime(len);
      const file = fileOf(c, lane) > 0 ? 0 : 1;
      if (t - reach > 0 || this.now + reach < this.doorFree[file]) continue;
      if (p.player) {
        this.gate = true;
        if (!this.wants()) continue;
      }
      if (n !== this.filling) this.inside = this.others = 0;
      this.filling = n;
      this.inside++;
      this.doorFree[file] = this.now + reach + 0.9;
      this.send(p, n, 0, len, door);
      if (!p.player) p.place = this.others++;
    }
  }

  private send(p: Person, n: number, place: number, len: number, door: number): void {
    this.lanes[p.lane].shift();
    this.lamps[p.lane] = 1.6;
    p.stage = 'go';
    p.s.lift.phase = 'board';
    p.arrival = n;
    p.place = place;
    p.len = len;
    p.along = -p.u;
    p.door = door;
    this.going.push(p);
    if (p.player) this.gate = false;
  }

  private wants(): boolean {
    return this.control.go || this.control.auto || this.quiet > PATIENCE;
  }

  private lane(k: number, dt: number): void {
    const l = this.lanes[k];
    const { c, player } = this;
    const close = CLOSE[c.foot ? 1 : 0];
    // Whoever stands behind the place that the player looks at lets him in.
    const guest = player && this.wait > 0 && k === player.lane + this.wish ? player : null;
    let last = guest ? guest.u + EASY[c.foot ? 1 : 0] - close : -Infinity;
    for (let i = 0; i < l.length; i++) {
      const p = l[i];
      const front = i ? l[i - 1] : null;
      if (p.player) {
        // Who still glides in goes along with the people ahead.
        if (!p.hold) continue;
        if (front && front.u > this.height + 0.1 && Math.abs(c.gates[k].a - this.column) < 0.5) {
          // He was the first one in the lane.
          l[i - 1] = p;
          l[i] = front;
          p.u = Math.min(p.u, Math.max(this.height, i > 1 ? l[i - 2].u + close : 0));
        } else if (l[i + 1]?.u < this.height - 0.1 && Math.abs(c.gates[k].a - this.column) > 0.5) {
          // Somebody has got ahead of him before he was in the lane.
          l[i] = l[i + 1];
          l[i + 1] = p;
          p.u = l[i].u + c.pitch;
          i--;
        } else p.u = Math.max(Math.min(p.u, front ? front.u + c.pitch : 0), p.u - WALK * dt);
        continue;
      }
      let to = front ? front.u + c.pitch : 0;
      // Not everybody closes up, but the line stays inside its lane.
      to = Math.max(to, Math.min(to + p.space * (front ? 1 : 0.06), i * c.pitch + 0.5));
      // The skis of the player are still in the lane that he leaves.
      if (player?.old === k && p.u > player.u) to = Math.max(to, player.u + c.pitch);
      if (guest && p.u > guest.u + close - YIELD) {
        to = Math.max(to, last + close);
        last = Math.max(last + close, p.u);
        if (p.u < to - 0.02) {
          p.v = 0;
          p.u = Math.min(to, p.u + 0.5 * dt);
          last = p.u;
          continue;
        }
      }
      // Nobody runs into somebody who comes in across the lanes.
      if (player?.hold && p.u > this.height && Math.abs(c.gates[k].a - this.column) < (k === player.lane ? 1.35 : 0.75)) to = Math.max(to, this.height + c.pitch);
      const gap = p.u - to;
      if (gap > 0.06 && p.v === 0) {
        p.react += dt;
        if (p.react < p.delay * (i ? this.slack : 1)) continue;
      }
      this.run(p, gap, p.u > this.rear + 1 ? HURRY : WALK, dt);
      if (p.v === 0) p.react = 0;
    }
  }

  /** Moves a person forward by at most `gap` metres. */
  private run(p: Person, gap: number, top: number, dt: number): void {
    const limit = gap <= 0.005 ? 0 : Math.min(top, Math.sqrt(2 * 0.9 * gap));
    p.v = p.v > limit ? Math.max(limit, p.v - 2.2 * dt) : Math.min(limit, p.v + 1.3 * dt);
    if (p.v < 0.02 && gap < 0.02) p.v = 0;
    const d = Math.min(Math.max(0, gap), p.v * dt);
    p.u -= d;
  }

  /** The player in line: W moves up, A and D change the lane, without a key he follows the others after a while. */
  private lead(p: Person, dt: number): void {
    const { c, control } = this;
    const l = this.lanes[p.lane];
    const i = l.indexOf(p);
    const front = i > 0 ? l[i - 1] : null;
    this.ahead = i;
    this.quiet = control.go || control.left || control.right ? 0 : this.quiet + dt;
    if (p.sidling >= 0) {
      p.sidestep(dt);
      return;
    }
    p.side = near(p.side, 0, 0.25 * dt);
    const step = control.right ? -1 : control.left ? 1 : 0;
    if (step && !(this.wait > 0 && this.wish === step)) this.ask(p, step);
    if (this.wait > 0) {
      // He stands still and goes as soon as there is a gap beside him.
      p.v = near(p.v, 0, 4.5 * dt);
      p.u = Math.min(p.u, Math.max(front ? front.u + c.pitch : 0, p.u - p.v * dt));
      this.wait -= dt;
      if (p.v > 0.6) return;
      if (this.change(p, p.lane + this.wish)) this.wait = 0;
      else if (!this.told) this.tell('full');
      this.told = true;
      return;
    }
    const to = front ? front.u + c.pitch : 0;
    const want = control.go || control.auto || this.quiet > PATIENCE;
    this.run(p, p.u - to, want ? (p.u > this.rear + 1 ? HURRY : WALK) : 0, dt);
  }
  private told = false;

  tell(key: Parameters<Say>[0]): void {
    if (this.hush <= 0) this.say(key);
    this.hush = 3;
  }

  /** The player wants to go over to the lane beside him. */
  private ask(p: Person, step: number): void {
    const { c } = this;
    const lane = p.lane + step;
    this.wait = 0;
    if (c.ua) return;
    if (lane < 0 || lane >= this.lanes.length || p.u < openFrom(c, p.lane, lane)) {
      if (c.fence) this.tell('rail');
    } else if (lane === c.fast && !this.open) this.tell('closed');
    else {
      this.wish = step;
      this.wait = WISH;
      this.asked = p.u;
      this.told = false;
    }
  }

  /** The player lets the one behind him go first. */
  after(p: Person): void {
    const l = this.lanes[p.lane];
    const i = l.indexOf(p);
    const next = l[i + 1];
    if (!next || next.u > this.height + this.c.pitch) return;
    l[i] = next;
    l[i + 1] = p;
    p.u = next.u + this.c.pitch;
  }

  /** The player has come to his lane, `u` metres from the gate and `side` beside its middle, and goes on in the line. */
  arrived(p: Person, u: number, side: number, speed: number): void {
    const l = this.lanes[p.lane];
    const i = l.indexOf(p);
    p.u = Math.max(u, i ? l[i - 1].u + CLOSE[this.c.foot ? 1 : 0] : 0);
    p.side = side;
    p.v = speed;
    p.hold = false;
    this.quiet = PATIENCE + 1;
  }

  /** Nobody of a lane is nearer than `air` metres to `u`. People who walk up to it need some way to stop, those ahead walk on. */
  private free(lane: number, u: number, air: number, but: Person | null): boolean {
    for (const q of this.lanes[lane]) {
      const at = q.u > u ? Math.max(u, q.u - (q.v * q.v) / 4.4) : q.u - Math.min(0.3 * q.v, (q.v * q.v) / 1.8);
      if (q !== but && Math.abs(at - u) < air) return false;
    }
    return true;
  }

  /** The player is still on his way to the line and heads for the lane beside. True if it is another one now. */
  choose(p: Person, lane: number, speed: number): boolean {
    const { c, height } = this;
    if (lane < 0 || lane >= this.lanes.length || c.ua) return false;
    if (lane === c.fast && !this.open) {
      this.tell('closed');
      return false;
    }
    const from = openFrom(c, p.lane, lane);
    // Between the barriers it is too late.
    if (height < from) {
      this.tell('rail');
      return false;
    }
    // A gap where he comes to a stop, else the end of the lane if he does not have to go back for it.
    const stop = height - (speed * speed) / 6.6;
    const [close, easy] = [CLOSE[c.foot ? 1 : 0], EASY[c.foot ? 1 : 0]];
    const l = this.lanes[lane];
    let u = NaN;
    if (l.length && l[l.length - 1].u > height)
      for (let d = 0; d <= 0.9 && !(u >= 0); d += 0.1)
        for (const s of [stop - d, stop + d]) {
          if (u >= 0 || s < from || s > stop + 0.2) continue;
          if (this.free(lane, s, easy, p) && this.free(lane, Math.min(height, s + 0.3), close, p)) u = s;
        }
    if (!(u >= 0)) {
      const end = this.tail(lane, height);
      const i = this.slot(lane, height);
      if (end > stop + 0.2 || (i < l.length && l[i].u < end + close)) {
        this.tell('full');
        return false;
      }
      u = end;
    }
    const own = this.lanes[p.lane];
    own.splice(own.indexOf(p), 1);
    p.u = u;
    p.lane = lane;
    this.insert(p);
    return true;
  }

  private insert(p: Person): void {
    const l = this.lanes[p.lane];
    let i = l.length;
    while (i > 0 && l[i - 1].u > p.u) i--;
    l.splice(i, 0, p);
  }

  /** Lane for somebody who comes in at `a`, `u` metres from the gates: the one before him, unless another one is clearly shorter. */
  laneAt(a: number, u = Infinity): number {
    const { c } = this;
    if (!c.ub) return this.shortest();
    let best = 0;
    let least = Infinity;
    for (let k = 0; k < c.gates.length; k++) {
      const off = Math.abs(c.gates[k].a - a) / c.between;
      if (k === c.fast && (!this.open || off > 0.5)) continue;
      let ahead = 0;
      for (const p of this.lanes[k]) if (p.u <= u + 0.3) ahead++;
      const cost = (k === c.fast ? 0 : ahead) + 0.7 * Math.max(0, off - 0.5) + (ahead < c.rows ? 0 : 9);
      if (cost < least) {
        least = cost;
        best = k;
      }
    }
    return best;
  }

  /** The player could go over to the fast lane from where he is. */
  get canPass(): boolean {
    const p = this.player;
    const { c } = this;
    if (!p || !this.open || c.fast < 0 || p.lane === c.fast || p.stage !== 'line') return false;
    return this.lanes[c.fast].length < this.lanes[p.lane].length && (p.hold ? this.height : p.u) >= openFrom(c, c.fast - 1, c.fast);
  }

  /** Straight sideways into a gap beside him, if there is one. */
  private change(p: Person, lane: number): boolean {
    const { c } = this;
    const k = c.foot ? 1 : 0;
    const from = openFrom(c, p.lane, lane);
    for (let d = 0; d < 2 * ALONG; d += 0.04)
      for (let e = -1; e < 2; e += 2) {
        const u = p.u + e * d;
        if (u < from || Math.abs(u - this.asked) > ALONG) continue;
        // On the way he passes the people of both lanes.
        if (!this.free(lane, u, EASY[k], null) || !this.free(p.lane, u, CLOSE[k], p)) continue;
        const own = this.lanes[p.lane];
        own.splice(own.indexOf(p), 1);
        const old = p.lane;
        p.lane = lane;
        p.sidle(old, (c.gates[old].a - c.gates[lane].a) * (c.ub ? 1 : 0), u - p.u);
        this.insert(p);
        return true;
      }
    return false;
  }

  private walk(p: Person, dt: number): void {
    const rest = p.len - p.along;
    const tau = this.tau(p.arrival) + (p.door && this.service.slow ? p.door / this.service.slow : 0);
    let top = PACE;
    if (p.player) {
      const { control } = this;
      this.quiet = control.go ? 0 : this.quiet + dt;
      if (!control.go && !control.auto && this.quiet < 2) top = 0;
      else if (tau < timeLeft(rest, p.v) + 0.6) top = PACE * 1.25;
    }
    p.side = near(p.side, 0, 0.3 * dt);
    const limit = Math.min(top, Math.max(this.c.foot && !p.player ? 0.7 : 0, Math.sqrt(2 * SLOW_DOWN * Math.max(0, rest))));
    p.v = p.v > limit ? Math.max(limit, p.v - 3 * dt) : Math.min(limit, p.v + SPEED_UP * dt);
    if (rest < 0.03) p.v = 0;
    p.along = Math.min(p.len, p.along + p.v * dt);
    if (this.c.ua) {
      // A belt has a place at any time.
      if (rest > 0.05 && tau < timeLeft(rest, p.v) - 0.4) {
        p.arrival = Math.max(this.next(timeLeft(rest, p.v)), this.given[p.place] + 1);
        this.given[p.place] = p.arrival;
      }
    } else if (p.len - p.along > 0.05 && !this.service.dwell) {
      // Whoever is late gets the carrier slowed down, and earlier when he does not even move.
      const go = p.v > 0.3 || top > 0;
      this.late = Math.max(this.late, timeLeft(p.len - p.along, p.v) + (go ? (this.c.foot ? -0.8 : 0.05) : 0.35 + 0.3 * (1 + this.service.stopTime)) - tau);
    }
    // The row looks back until the chair is there; the chair comes from behind on the side of the axis.
    p.s.lift.look = !this.c.foot && !this.c.ua && p.len - p.along < 0.2 && tau > 0.3 ? -Math.min(1, this.c.ready) : 0;
  }

  /** Takes one person out of the walk whose carrier is there in `ahead` lift seconds. */
  pick(ahead: number): Person | null {
    for (let i = this.going.length - 1; i >= 0; i--) {
      const p = this.going[i];
      const rest = p.len - p.along;
      const tau = this.tau(p.arrival) + (p.door && this.service.slow ? p.door / this.service.slow : 0);
      if (tau > ahead || rest > (this.c.foot ? 0.05 : 1.2)) continue;
      this.going.splice(i, 1);
      this.boarded++;
      p.stage = 'seat';
      p.s.lift.phase = 'ride';
      p.s.lift.look = 0;
      p.since = this.tau(p.arrival);
      return p;
    }
    return null;
  }

  /* --------------------------------------------------------------- places */

  private at(lane: number, u: number, out: Spot): Spot {
    const { c, spur } = this;
    const g = c.gates[lane];
    const in0 = Math.min(u, this.rear);
    const more = Math.max(0, u - this.rear);
    out.a = g.a - c.ua * in0 + spur.a * more;
    out.b = g.b - c.ub * in0 + spur.b * more;
    const w = Math.min(1, more / 1.4);
    const ha = c.ua + (-spur.a - c.ua) * w;
    const hb = c.ub + (-spur.b - c.ub) * w;
    const l = hypot2(ha, hb) || 1;
    out.ha = ha / l;
    out.hb = hb / l;
    return out;
  }

  /** Where a person stands, in the frame of the station. */
  place(p: Person, out: Spot): Spot {
    // Sideways out of the lane, and turned a little; on the way to the carrier everybody straightens up.
    const w = p.stage === 'go' ? Math.max(0, 1 - Math.max(0, p.along) / 1.2) : 1;
    if (p.stage === 'go') wayAt(this.c, p.lane, this.c.foot ? 0 : p.place, p.along, p.door, out);
    else this.at(p.lane, p.u - p.behind, out);
    const s = p.side + p.sway * w;
    out.a -= out.hb * s * (this.c.ub ? 1 : 0);
    out.b += out.ha * s;
    const c = Math.cos(p.turned * w);
    const q = Math.sin(p.turned * w);
    const { ha, hb } = out;
    out.ha = ha * c - hb * q;
    out.hb = ha * q + hb * c;
    return out;
  }

  /** Metres that people stand behind the gates at most. */
  get depth(): number {
    return this.rear;
  }
}
