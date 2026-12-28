import { Spring } from './spring';

const DEG = Math.PI / 180;
const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Turn of the view for a finger that wipes over the shorter side of the picture, rad. */
const SWIPE = Math.PI;
/** A finger goes up and down less far than to the side. */
const RISE = 0.8;
/** The same for a mouse, rad per CSS px. */
const MOUSE = 0.005;
/** Turn of the view for a stick held at its end, rad/s. */
const STICK = 150 * DEG;
const STICK_RISE = 80 * DEG;

/** Seconds over which the speed of the hand is averaged, and in which the view comes to rest after it. */
const FEEL = 0.045;
const GLIDE = 0.16;
/** Fastest glide, rad/s, and the one that counts as rest. */
const THROW = 260 * DEG;
/** Share of the glide after a stick, which has a soft end of its own. */
const STICK_GLIDE = 0.35;
const REST = 0.5 * DEG;

/** Seconds for which a skier on the move keeps a view that was let go. */
export const LINGER = 0.6;
/** Stiffness of the ways back, 1/s: while skiing, when setting off and for a call, and for a view that the game leads. */
const BACK = 6.5;
const GENTLY = 4.6;
const LED = 3.2;
/** Fastest turn on these ways, rad/s. */
export const FASTEST = 110 * DEG;

/** What becomes of the view while nobody turns it. */
export interface Rule {
  /** The view of the player stays until something calls. */
  stay: boolean;
  /** Direction beside the skis to which the game turns the view by itself; null leaves it where it is. */
  lead: number | null;
}

/**
 * View that the player turns away from the direction of the skis, with a finger, the mouse or a stick. Whoever turns it
 * owns it: `mine` lasts until the skier is under way again or `call` asks for attention.
 */
export class Look {
  yaw = 0;
  pitch = 0;
  /** The view is where the player has put it. */
  mine = false;
  /** Farthest turn to the side and range up and down, rad. */
  most = Infinity;
  low = -0.95;
  high = 0.95;

  /** Turned by hand since the start, rad. */
  turned = 0;

  private held = false;
  /** Held without a movement yet: the view stops where it is. */
  private grip = false;
  private free = 9;
  private wayX = 0;
  private wayY = 0;
  private vx = 0;
  private vy = 0;
  private glide = 1;
  private stiff = LED;
  private readonly back = [new Spring(), new Spring()];

  /** Way of a finger, CSS px, on a picture whose shorter side is `width`. */
  finger(x: number, y: number, width: number): void {
    this.glide = 1;
    this.by((x / width) * SWIPE, (-y / width) * SWIPE * RISE);
  }

  mouse(x: number, y: number): void {
    this.glide = 1;
    this.by(x * MOUSE, -y * MOUSE * RISE);
  }

  /** Stick of a gamepad, -1..1, positive to the right and up. */
  stick(x: number, y: number, dt: number): void {
    this.glide = STICK_GLIDE;
    this.by(x * STICK * dt, y * STICK_RISE * dt);
  }

  private by(x: number, y: number): void {
    this.wayX += x;
    this.wayY += y;
  }

  /** The view goes back at once, even under a finger that rests. */
  call(): void {
    if (this.mine) this.leave(GENTLY);
  }

  /** The view starts anew, straight ahead. */
  cut(): void {
    this.yaw = this.pitch = this.vx = this.vy = this.wayX = this.wayY = 0;
    this.mine = this.grip = false;
    this.free = 9;
    this.stiff = LED;
    for (const s of this.back) s.set(0);
  }

  /** Takes over a turn that the view has made by itself, so that nothing moves when the player reaches for it. */
  take(yaw: number): void {
    this.yaw += yaw;
  }

  private leave(stiff: number): void {
    this.mine = this.grip = false;
    this.stiff = stiff;
    this.back[0].v = clamp(this.vx, -FASTEST, FASTEST);
    this.back[1].v = clamp(this.vy, -FASTEST, FASTEST);
    this.vx = this.vy = 0;
  }

  /** One picture. `held`: a finger, the mouse button or a stick has hold of the view. Returns true when the player takes it over. */
  update(dt: number, held: boolean, rule: Rule): boolean {
    const moved = this.wayX !== 0 || this.wayY !== 0;
    const caught = moved && !this.mine;
    if (caught || (held && !this.held)) {
      this.mine ||= moved;
      this.grip = true;
      this.vx = this.vy = 0;
    }
    if (!held) this.grip = false;
    this.held = held;
    if (this.mine) {
      if (held || moved) {
        this.free = 0;
        const k = dt > 0 ? 1 - Math.exp(-dt / FEEL) : 0;
        this.vx += (clamp(this.wayX / (dt || 1), -THROW, THROW) * this.glide - this.vx) * k;
        this.vy += (clamp(this.wayY / (dt || 1), -THROW, THROW) * this.glide - this.vy) * k;
        this.yaw += this.wayX;
        this.pitch += this.wayY;
        this.turned += Math.abs(this.wayX) + Math.abs(this.wayY);
      } else {
        this.free += dt;
        /* The exact way of a glide that dies away, the same at any number of pictures. */
        const e = Math.exp(-dt / GLIDE);
        this.yaw += this.vx * GLIDE * (1 - e);
        this.pitch += this.vy * GLIDE * (1 - e);
        this.vx = Math.abs(this.vx * e) < REST ? 0 : this.vx * e;
        this.vy = Math.abs(this.vy * e) < REST ? 0 : this.vy * e;
        if (!rule.stay && this.free > LINGER) this.leave(this.free - dt > LINGER ? GENTLY : BACK);
      }
      this.wayX = this.wayY = 0;
      if (this.most < Math.PI) this.yaw = clamp(wrap(this.yaw), -this.most, this.most);
      this.pitch = clamp(this.pitch, this.low, this.high);
      if (this.mine) return caught;
    }
    const [yaw, pitch] = this.back;
    if (rule.lead === null || this.grip) {
      yaw.v = pitch.v = 0;
      return caught;
    }
    /* The short way round. */
    yaw.x = rule.lead + wrap(this.yaw - rule.lead);
    pitch.x = this.pitch;
    const near = Math.abs(yaw.x - rule.lead) + Math.abs(pitch.x) < 0.002;
    const stiff = this.stiff;
    if (near) this.stiff = LED;
    this.yaw = yaw.within(rule.lead, stiff, FASTEST, dt);
    this.pitch = pitch.within(0, stiff, FASTEST, dt);
    return caught;
  }
}
