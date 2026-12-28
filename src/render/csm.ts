import {
  BufferAttribute,
  BufferGeometry,
  DepthTexture,
  FloatType,
  GreaterEqualCompare,
  InstancedMesh,
  LessEqualCompare,
  LinearFilter,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  OrthographicCamera,
  RedFormat,
  Scene,
  UnsignedByteType,
  UnsignedShortType,
  Vector2,
  Vector3,
  WebGLRenderTarget,
  type Material,
  type Object3D,
  type SkinnedMesh,
  type WebGLRenderer,
} from 'three';
import { CASCADES, SHADOW_LAYER, SHADOW_RADIUS as RADIUS, type Shared } from './shared';

/** Receiver offset towards the sun, metres. */
const BIAS = [0.015, 0.06, 0.25] as const;

/** Layer for objects that belong into one cascade only. */
export const cascadeLayer = (i: number): number => 4 + i;

const CASTING = (1 << SHADOW_LAYER) | (1 << cascadeLayer(0)) | (1 << cascadeLayer(1)) | (1 << cascadeLayer(2));

/**
 * Three sun shadow cascades in one depth atlas, for trees, skiers, lifts and the near terrain.
 * Only the first is redrawn every frame; the coarser ones alternate.
 */
export class Cascades {
  readonly target: WebGLRenderTarget;
  bytes: number;
  drawCalls = 0;
  private readonly cams: OrthographicCamera[] = [];
  private readonly centre = Array.from({ length: CASCADES }, () => new Vector3());
  private readonly basis = Array.from({ length: CASCADES }, () => ({ r: new Vector3(), u: new Vector3(), s: new Vector3() }));
  /** For single meshes, instances and bodies with bones: three builds the key of a program anew whenever one material changes between them. */
  private readonly depths = [0, 1, 2].map(() => new MeshBasicMaterial({ colorWrite: false }));
  /** What throws a shadow, as a flat list: first with their own materials, then by the kinds of `depths`. */
  private readonly casters = new Scene();
  private readonly kinds: Mesh[][] = [[], [], [], []];
  private readonly worn: (Material | Material[])[] = [];
  private readonly reversed: boolean;
  /** Half the reach along the sun, metres. */
  private readonly depth: number;
  private frame = 0;
  private readonly tmp = new Vector3();

  constructor(
    private readonly renderer: WebGLRenderer,
    private readonly shared: Shared,
    readonly size: number,
    /** Refresh interval of each cascade in frames. */
    private readonly every: readonly [number, number, number],
    private readonly lean: boolean,
  ) {
    this.depth = lean ? 450 : 700;
    this.casters.matrixWorldAutoUpdate = false;
    this.reversed = renderer.capabilities.reversedDepthBuffer;
    const depth = new DepthTexture(size * CASCADES, size, lean ? UnsignedShortType : FloatType);
    depth.compareFunction = this.reversed ? GreaterEqualCompare : LessEqualCompare;
    depth.minFilter = depth.magFilter = LinearFilter;
    this.target = new WebGLRenderTarget(size * CASCADES, size, {
      format: RedFormat,
      type: UnsignedByteType,
      depthTexture: depth,
      generateMipmaps: false,
    });
    this.target.scissorTest = true;
    // While the world loads, particles are drawn before the first shadow; WebKit refuses a map without its comparison.
    renderer.initRenderTarget(this.target);
    this.depthOnly();
    this.bytes = size * size * CASCADES * (lean ? 2 : 4);
    shared.tShadow.value = depth;
    (shared.uShadowT.value as Vector2).set(1 / (size * CASCADES), 1 / size);
    for (let i = 0; i < CASCADES; i++) {
      const r = RADIUS[i];
      const c = new OrthographicCamera(-r, r, r, -r, 0, this.depth * 2);
      c.layers.set(SHADOW_LAYER);
      c.layers.enable(cascadeLayer(i));
      c.matrixAutoUpdate = false;
      this.cams.push(c);
    }
  }

  static radius(i: number): number {
    return RADIUS[i];
  }
  center(i: number): Vector3 {
    return this.centre[i];
  }
  camera(i: number): OrthographicCamera {
    return this.cams[i];
  }

  /** Which cascades are redrawn in the coming frame. */
  due(i: number): boolean {
    return this.frame < 4 || (this.frame + i) % this.every[i] === 0;
  }

  /** Places the cascades and refreshes the lookup matrices. `ahead` is the horizontal view direction. */
  update(cam: Vector3, focus: Vector3, ahead: Vector3, sun: Vector3): void {
    this.frame++;
    for (let i = 0; i < CASCADES; i++) {
      const b = this.basis[i];
      if (this.due(i)) {
        b.s.copy(sun);
        if (b.s.y < 0.03) {
          b.s.y = 0.03;
          b.s.normalize();
        }
        b.r.set(b.s.z, 0, -b.s.x).normalize();
        b.u.crossVectors(b.s, b.r);
        const r = RADIUS[i];
        const push = i === 0 ? 2 : i === 1 ? 30 : 170;
        const c = this.centre[i].copy(focus).addScaledVector(ahead, push);
        // Snapping to whole texels keeps the shadow edges still while the window moves.
        const t = (2 * r) / this.size;
        const x = c.dot(b.r);
        const y = c.dot(b.u);
        c.addScaledVector(b.r, Math.round(x / t) * t - x).addScaledVector(b.u, Math.round(y / t) * t - y);
        const o = this.cams[i];
        this.tmp.copy(c).addScaledVector(b.s, this.depth);
        o.matrix.makeBasis(b.r, b.u, b.s).setPosition(this.tmp);
        o.updateMatrixWorld(true);
      }
      const c = this.centre[i];
      const k = 1 / (2 * RADIUS[i]);
      const dx = cam.x - c.x;
      const dy = cam.y - c.y;
      const dz = cam.z - c.z;
      const ou = (b.r.x * dx + b.r.y * dy + b.r.z * dz) * k + 0.5;
      const ov = (b.u.x * dx + b.u.y * dy + b.u.z * dz) * k + 0.5;
      const dist = b.s.x * dx + b.s.y * dy + b.s.z * dz + BIAS[i];
      const kd = 1 / (2 * this.depth);
      const f = this.reversed ? 1 : -1;
      const od = (this.reversed ? 1 : 0) + (this.reversed ? -1 : 1) * (this.depth - dist) * kd;
      (this.shared.uShadowM.value[i] as Matrix4).set(
        (b.r.x * k) / CASCADES, (b.r.y * k) / CASCADES, (b.r.z * k) / CASCADES, (ou + i) / CASCADES,
        b.u.x * k, b.u.y * k, b.u.z * k, ov,
        b.s.x * kd * f, b.s.y * kd * f, b.s.z * kd * f, od,
        0, 0, 0, 1,
      );
    }
  }

  /** Has the programs ready before the first body of each kind throws a shadow. */
  prepare(): Promise<unknown> {
    // The program also depends on what a vertex carries.
    const none = new BufferGeometry();
    for (const k of ['position', 'normal']) none.setAttribute(k, new BufferAttribute(new Float32Array(3), 3));
    const [plain, many] = this.depths;
    this.renderer.setRenderTarget(this.target);
    return this.renderer.compileAsync(new Scene().add(new Mesh(none, plain), new InstancedMesh(none, many, 1)), this.cams[0]);
  }

  render(scene: Scene): void {
    const r = this.renderer;
    this.drawCalls = 0;
    if (![0, 1, 2].some((i) => this.due(i))) return;
    this.collect(scene);
    r.sortObjects = false;
    for (let i = 0; i < CASCADES; i++) {
      if (!this.due(i)) continue;
      this.target.viewport.set(i * this.size, 0, this.size, this.size);
      this.target.scissor.set(i * this.size, 0, this.size, this.size);
      r.setRenderTarget(this.target);
      r.clear(false, true, false);
      r.render(this.casters, this.cams[i]);
      this.drawCalls += r.info.render.calls;
    }
    r.sortObjects = true;
    const { worn, casters } = this;
    const own = this.kinds[0].length;
    for (let k = 0; k < worn.length; k++) (casters.children[own + k] as Mesh).material = worn[k];
    worn.length = casters.children.length = 0;
  }

  private collect(scene: Object3D): void {
    const { kinds, casters, worn } = this;
    for (const k of kinds) k.length = 0;
    this.gather(scene);
    for (let k = 0; k < kinds.length; k++)
      for (const m of kinds[k]) {
        casters.children.push(m);
        if (k === 0) continue;
        worn.push(m.material);
        m.material = this.depths[k - 1];
      }
  }

  private gather(o: Object3D): void {
    if (!o.visible) return;
    if ((o as Mesh).isMesh && o.layers.mask & CASTING) {
      const i = o as InstancedMesh;
      const own = ((o as Mesh).material as Material).allowOverride === false;
      if (own) this.kinds[0].push(o as Mesh);
      else if (!i.isInstancedMesh) this.kinds[(o as SkinnedMesh).isSkinnedMesh ? 3 : 1].push(o as Mesh);
      else if (i.count > 0) this.kinds[2].push(i);
    }
    for (const c of o.children) this.gather(c);
  }

  /**
   * Takes the colours off the target: nobody reads them, and a chip that draws in tiles would fetch and write them. The
   * library insists on the texture, so one pixel of it stays. Invalidating the colours instead splits the pass in some
   * drivers and has the depth written and fetched once more.
   */
  private depthOnly(): void {
    const { renderer: r, target } = this;
    const gl = r.getContext() as WebGL2RenderingContext;
    const before = r.getRenderTarget();
    r.setRenderTarget(target);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
    r.setRenderTarget(before);
    const { __webglTexture } = r.properties.get(target.texture) as { __webglTexture: WebGLTexture };
    r.state.bindTexture(gl.TEXTURE_2D, __webglTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, null);
    r.state.unbindTexture();
  }

  dispose(): void {
    this.target.depthTexture?.dispose();
    this.target.dispose();
    for (const m of this.depths) m.dispose();
  }
}
