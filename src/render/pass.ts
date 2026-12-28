import {
  BufferAttribute,
  BufferGeometry,
  GLSL3,
  Mesh,
  NoBlending,
  OrthographicCamera,
  RawShaderMaterial,
  Scene,
  type Blending,
  type IUniform,
  type WebGLRenderer,
  type WebGLRenderTarget,
} from 'three';

export const PRECISION = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp usampler2D;
precision highp sampler2DArray;
precision highp sampler2DShadow;
`;

const triangle = new BufferGeometry();
triangle.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);

/** Lets the driver compile the programs side by side; the first use of each would wait for it. */
export function ready(renderer: WebGLRenderer, passes: Pass[]): Promise<unknown> {
  return Promise.all(passes.map((p) => renderer.compileAsync(p.scene, camera)));
}

/** Full-screen triangle with its own fragment shader. The shader writes `outColor` and may read `vUv`. */
export class Pass {
  readonly material: RawShaderMaterial;
  readonly uniforms: Record<string, IUniform>;
  readonly scene = new Scene();

  constructor(
    fragment: string,
    uniforms: Record<string, IUniform>,
    opts: {
      blending?: Blending;
      defines?: Record<string, string | number>;
      outputs?: number;
      /** The target holds the bits of floats as integers: every WebGL 2 can draw into those. */
      bits?: boolean;
    } = {},
  ) {
    this.uniforms = uniforms;
    // Further targets are written as outColor1, outColor2 ...
    let out = opts.bits ? 'layout(location=0) out uvec4 outBits; vec4 outColor;' : 'layout(location=0) out vec4 outColor;';
    for (let k = 1; k < (opts.outputs ?? 1); k++) out += ` layout(location=${k}) out vec4 outColor${k};`;
    this.material = new RawShaderMaterial({
      glslVersion: GLSL3,
      uniforms,
      defines: opts.defines ?? {},
      vertexShader: `${PRECISION}in vec3 position; out vec2 vUv; void main(){ vUv=position.xy*0.5+0.5; gl_Position=vec4(position.xy,0.0,1.0); }`,
      fragmentShader: `${PRECISION}in vec2 vUv; ${out}\n${opts.bits ? `${fragment.replace('void main()', 'void run()')}\nvoid main(){ run(); outBits = floatBitsToUint(outColor); }` : fragment}`,
      depthTest: false,
      depthWrite: false,
      blending: opts.blending ?? NoBlending,
    });
    const mesh = new Mesh(triangle, this.material);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    this.scene.matrixWorldAutoUpdate = false;
  }

  render(renderer: WebGLRenderer, target: WebGLRenderTarget | null, layer = 0): void {
    renderer.setRenderTarget(target, layer);
    renderer.render(this.scene, camera);
  }

  /** Draws in horizontal bands so that one long pass does not block the GPU at once. */
  renderBands(renderer: WebGLRenderer, target: WebGLRenderTarget, bands: number): void {
    const gl = renderer.getContext();
    target.scissorTest = true;
    for (let k = 0; k < bands; k++) {
      const y0 = Math.floor((k * target.height) / bands);
      const y1 = Math.floor(((k + 1) * target.height) / bands);
      target.scissor.set(0, y0, target.width, y1 - y0);
      this.render(renderer, target);
      gl.flush();
    }
    target.scissorTest = false;
    target.scissor.set(0, 0, target.width, target.height);
  }

  dispose(): void {
    this.material.dispose();
  }
}
