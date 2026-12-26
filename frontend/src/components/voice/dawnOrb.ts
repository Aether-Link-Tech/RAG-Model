// Live voice orb, ported from the Dawn AI orb (Desktop/Dawn-AI/frontend/js/dawn-orb.js).
// WebGL only, no libraries: a glass sphere of plasma ribbons with wave rings and side waveforms.
// Everything grows with `level` (your mic while listening, the agent's voice while speaking, 0..1)
// and the state tints it: listening = cyan, thinking = violet, speaking = full rainbow.

export type OrbState = 'idle' | 'listening' | 'thinking' | 'speaking';

const STATES: Record<OrbState, { hue: number; tint: number; col: string }> = {
  idle: { hue: 0.55, tint: 0.15, col: '#00f3ff' },
  listening: { hue: 0.55, tint: 0.15, col: '#00f3ff' },
  thinking: { hue: 0.75, tint: 0.45, col: '#9478ff' },
  speaking: { hue: 0.0, tint: 0.0, col: '#f25bd0' },
};

const VS = `
    attribute vec2 aPos;
    varying vec2 vUv;
    void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;

const FS = `
    precision highp float;
    uniform vec2  uRes;
    uniform float uTime, uRadius, uEnergy, uIntro, uHue, uTint;
    uniform vec3  uColA;
    varying vec2  vUv;
    #define PI  3.14159265
    #define TAU 6.2831853

    float h1(float n) { return fract(sin(n) * 43758.5453123); }
    float n1(float x) { float i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f); return mix(h1(i), h1(i + 1.0), f); }
    float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    float n2(vec2 p) {
      vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
      return mix(mix(h2(i), h2(i + vec2(1.0, 0.0)), f.x), mix(h2(i + vec2(0.0, 1.0)), h2(i + vec2(1.0, 1.0)), f.x), f.y);
    }
    float fbm(vec2 p) {
      float v = 0.0, a = 0.5;
      for (int i = 0; i < 4; i++) { v += a * n2(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; }
      return v;
    }
    vec3 rainbow(float t) { return 0.5 + 0.5 * cos(TAU * (t + vec3(0.0, 0.33, 0.67))); }
    vec3 hue(float t) { return mix(rainbow(t + uHue), uColA, uTint); }

    void main() {
      vec2 p = (vUv * uRes - 0.5 * uRes) / uRadius;      // sphere radius = 1
      float r = length(p), a = atan(p.y, p.x), t = uTime, e = uEnergy;
      float ang = (a + PI) / TAU;                         // 0..1 around the ring
      vec3 col = vec3(0.0);
      float body = 0.0;

      // ---- glass sphere with plasma ribbons -----------------------------------
      if (r < 1.0) {
        float z = sqrt(1.0 - r * r);
        vec2 q = p / (0.55 + 0.45 * z);                   // lens bulge: looks 3D
        float sw = t * 0.25 + (1.0 - r) * 1.6;            // swirl, faster at the centre
        q = mat2(cos(sw), -sin(sw), sin(sw), cos(sw)) * q;
        float w = fbm(q * 1.4 + vec2(t * 0.12, -t * 0.09));
        float v = fbm(q * 2.1 + w * 2.8 + vec2(-t * 0.07, t * 0.11));
        float fil  = pow(1.0 - abs(sin((v * 5.0 + t * 0.20) * PI)), 8.0);
        float fil2 = pow(1.0 - abs(sin((w * 4.0 - t * 0.15) * PI)), 12.0);
        vec3 c = mix(vec3(0.03, 0.05, 0.25), vec3(0.18, 0.08, 0.45), v) * (0.8 + 0.6 * e);
        c += hue(v * 0.9 + ang * 0.5 + t * 0.03) * fil  * (0.8 + 1.4 * e);
        c += hue(w + 0.5)                         * fil2 * (0.5 + 1.0 * e);
        c += vec3(0.55, 0.9, 1.0) * exp(-r * r * 7.0) * (0.45 + 0.9 * e);   // core
        c += hue(ang + t * 0.05) * pow(r, 5.0) * 0.8;                        // fresnel edge
        vec2 hl = p - vec2(-0.38, 0.42);
        c += vec3(1.0) * exp(-dot(hl, hl) * 14.0) * 0.22;                    // glint
        float m = smoothstep(1.0, 0.985, r);
        col += c * m;
        body = m;
      }

      // ---- rim glow ------------------------------------------------------------
      col += hue(ang + t * 0.05) * exp(-abs(r - 1.0) * 16.0) * (0.5 + 0.8 * e) * uIntro;
      col += uColA * exp(-max(r - 1.0, 0.0) * 3.0) * step(1.0, r) * 0.06 * (1.0 + e) * uIntro;

      // ---- waveform lines + equalizer bars to the left and right ---------------
      float ax = abs(p.x);
      float side = smoothstep(0.92, 1.12, r) * uIntro;
      float fall = exp(-max(ax - 1.0, 0.0) * 0.7);
      float amp = (0.05 + 0.35 * e) * fall;
      for (int i = 0; i < 5; i++) {
        float fi = float(i);
        float yy = sin(ax * (3.5 + fi * 2.1) - t * (2.0 + fi * 0.8) + fi * 1.9)
                 * amp * (1.0 - fi * 0.15) * (0.4 + 0.6 * n1(ax * 2.0 + fi * 5.0 - t * 1.2));
        float ln = exp(-pow((p.y - yy) / (0.016 + 0.012 * e), 2.0));
        col += hue(0.5 + ax * 0.15 + fi * 0.12) * ln * fall * 1.0 * side;
      }
      col += vec3(0.7, 0.95, 1.0) * exp(-pow(p.y / 0.022, 2.0)) * exp(-max(ax - 1.0, 0.0) * 1.2) * (0.6 + e) * side;
      float bx = ax * 18.0, bb = floor(bx), bd = abs(fract(bx) - 0.5);
      float bh = (0.03 + n1(bb * 1.3 - t * 3.0) * (0.08 + 0.5 * e)) * fall;
      col += hue(0.45 + ax * 0.15) * step(bd, 0.16) * smoothstep(bh, bh * 0.3, abs(p.y)) * 0.85 * side;

      // ---- wave rings: glowing lines rippling around the sphere ---------------
      // integer frequencies keep every ring seamless; the ripples swell with the voice
      if (r > 0.98) {
        for (int i = 0; i < 6; i++) {
          float fi = float(i);
          float dir = mod(fi, 2.0) * 2.0 - 1.0;          // neighbours flow in opposite directions
          float wav = sin(a * (3.0 + fi) + dir * t * (1.1 + 0.25 * fi) + fi * 1.7) * 0.50
                    + sin(a * (6.0 + 2.0 * fi) - dir * t * (1.9 + 0.35 * fi) + fi * 0.9) * 0.32
                    + sin(a * (11.0 + fi) + t * (3.2 + 0.5 * fi)) * 0.18 * (0.3 + e);
          float amp = (0.05 + 0.42 * e) * (1.0 - 0.08 * fi);
          float rr = 1.05 + 0.06 * fi + wav * amp * uIntro;
          float d = r - rr;
          float wdt = 0.008 + 0.010 * e;
          float ln = exp(-d * d / (wdt * wdt)) + exp(-abs(d) * 38.0) * 0.22;
          col += hue(ang + fi * 0.13 + t * 0.04) * ln * (1.0 - 0.11 * fi) * (0.75 + 0.9 * e) * uIntro;
        }
      }

      col = 1.0 - exp(-col * 1.3);                        // tone map
      float alpha = clamp(max(max(col.r, col.g), max(col.b, body * 0.97)), 0.0, 1.0);
      gl_FragColor = vec4(col, alpha);                    // premultiplied
    }`;

function hexToRgb(h: string): [number, number, number] {
  const n = parseInt(h.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

interface Program {
  prog: WebGLProgram;
  u: Record<string, WebGLUniformLocation | null>;
}

function compile(gl: WebGLRenderingContext, vs: string, fs: string): Program {
  const prog = gl.createProgram();
  if (!prog) throw new Error('WebGL program unavailable');
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vs],
    [gl.FRAGMENT_SHADER, fs],
  ] as const) {
    const sh = gl.createShader(type);
    if (!sh) throw new Error('WebGL shader unavailable');
    gl.shaderSource(sh, source);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) ?? 'shader error');
    gl.attachShader(prog, sh);
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link error');
  const u: Program['u'] = {};
  const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS) as number;
  for (let i = 0; i < n; i += 1) {
    const info = gl.getActiveUniform(prog, i);
    if (info) u[info.name] = gl.getUniformLocation(prog, info.name);
  }
  return { prog, u };
}

export class DawnOrb {
  private gl: WebGLRenderingContext;
  private canvas: HTMLCanvasElement;
  private size: number;
  private introStart = performance.now();
  private time = 0;
  private last = 0;
  private hue: number;
  private tint: number;
  private col: [number, number, number];
  private reduceMotion: boolean;
  private p: Program;
  private quad: WebGLBuffer | null;
  private aPos: number;
  // Canvas size in CSS pixels, kept up to date by the observer so drawing never has to measure the page.
  private box = { w: 0, h: 0 };
  private observer: ResizeObserver | null = null;
  // Picture quality: drops a step when the computer cannot keep up, so the ball stays smooth.
  private quality = 1;
  private slowFrames = 0;

  /** Throws if WebGL is unavailable; callers fall back to a CSS orb. */
  constructor(canvas: HTMLCanvasElement, { size = 0.27 }: { size?: number } = {}) {
    const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: true });
    if (!gl) throw new Error('WebGL unavailable');
    this.gl = gl;
    this.canvas = canvas;
    this.size = size;
    const s = STATES.listening;
    this.hue = s.hue;
    this.tint = s.tint;
    this.col = hexToRgb(s.col);
    this.reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    this.p = compile(gl, VS, FS);
    this.quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    this.aPos = gl.getAttribLocation(this.p.prog, 'aPos');
    this.measure();
    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(() => this.measure());
      this.observer.observe(canvas);
    }
  }

  /** Grow-in animation (call when the orb opens). */
  intro(): void {
    this.introStart = performance.now();
  }

  /** Sphere radius in CSS pixels (used to hit-test clicks on the orb). */
  radiusCss(): number {
    const rc = this.canvas.getBoundingClientRect();
    return this.size * Math.min(rc.width, rc.height);
  }

  dispose(): void {
    const { gl } = this;
    this.observer?.disconnect();
    if (this.quad) gl.deleteBuffer(this.quad);
    gl.deleteProgram(this.p.prog);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  private measure(): void {
    this.box = { w: this.canvas.clientWidth, h: this.canvas.clientHeight };
  }

  /** Lower the picture quality one step after a run of slow frames. */
  private watchSpeed(ms: number): void {
    if (ms > 200) return; // the tab was in the background
    this.slowFrames = ms > 24 ? this.slowFrames + 1 : Math.max(0, this.slowFrames - 0.5);
    if (this.slowFrames > 12 && this.quality > 0.4) {
      this.quality *= 0.75;
      this.slowFrames = 0;
    }
  }

  private resize(): [number, number] {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.75) * this.quality;
    const w = Math.max(1, Math.round(this.box.w * dpr));
    const h = Math.max(1, Math.round(this.box.h * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    return [w, h];
  }

  /** Draw one frame; call from requestAnimationFrame. */
  render(level = 0, state: OrbState = 'listening'): void {
    const { gl } = this;
    const now = performance.now();
    if (this.last) this.watchSpeed(now - this.last);
    const dt = Math.min(0.05, (now - (this.last || now)) / 1000);
    this.last = now;
    const e = Math.max(0, Math.min(1, level));
    // always moving; a louder voice = faster, bigger, wilder
    const speed = this.reduceMotion ? 0.15 : 0.5 + 2.2 * e + (state === 'thinking' ? 0.4 : 0);
    this.time += dt * speed;
    const intro = this.reduceMotion ? 1 : Math.min(1, (now - this.introStart) / 1100);
    const introE = 1 - Math.pow(1 - intro, 3);

    // ease toward the state's look (speaking slowly cycles the rainbow)
    const st = STATES[state] ?? STATES.listening;
    const wantHue = state === 'speaking' ? (this.time * 0.03) % 1 : st.hue;
    this.hue += (wantHue - this.hue) * 0.05;
    this.tint += (st.tint - this.tint) * 0.05;
    const tc = hexToRgb(st.col);
    for (let i = 0; i < 3; i += 1) this.col[i] += (tc[i] - this.col[i]) * 0.05;

    const [w, h] = this.resize();
    const radius = this.size * Math.min(w, h) * (0.7 + 0.3 * introE) * (1 + 0.04 * e);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.BLEND);

    const { prog, u } = this.p;
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.enableVertexAttribArray(this.aPos);
    gl.vertexAttribPointer(this.aPos, 2, gl.FLOAT, false, 0, 0);
    gl.uniform2f(u.uRes, w, h);
    gl.uniform1f(u.uTime, this.time);
    gl.uniform1f(u.uRadius, radius);
    gl.uniform1f(u.uEnergy, e);
    gl.uniform1f(u.uIntro, introE);
    gl.uniform1f(u.uHue, this.hue);
    gl.uniform1f(u.uTint, this.tint);
    gl.uniform3fv(u.uColA, this.col);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }
}
