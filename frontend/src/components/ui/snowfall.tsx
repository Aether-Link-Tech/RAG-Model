import { useEffect, useRef, useState } from 'react';

// Soft falling snow for the workspace pages, drawn on two canvases:
// - the back one holds the falling flakes. It sits behind the page, so flakes
//   never cover text, cards or buttons. Around text (`softSelector`) they are
//   also blurry and faint, so reading stays easy.
// - the front one holds the snow cap on the chat input and the snowballs.
// - Falling flakes settle on top of the chat input box (`pileSelector`) and
//   slowly build up a cap of snow, like real snow.
// - Move the mouse along the snow to push it into a ball. Push it from either
//   side: it rolls on a little, picks up snow as it grows, and falls off at the
//   ends of the box.
// - Press on a snowball, drag and let go to throw it. You can also press and
//   hold on an empty part of the page to make a new one.
// The canvas never takes clicks, pauses when the tab is hidden and is turned off
// for people who ask their system to reduce motion.

export interface SnowfallProps {
  /** Flakes per 10 000 px² of screen; the total is capped by maxFlakes. */
  density?: number;
  /** Upper limit on the number of flakes. */
  maxFlakes?: number;
  /** Fall speed multiplier; 1 is a calm snowfall. */
  speed?: number;
  /** CSS selector of the box that snow settles on (the chat input). */
  pileSelector?: string;
  /** Allow rolling, making and throwing snowballs with the mouse. */
  snowballs?: boolean;
  /** CSS selector of the parts people read: flakes there are blurry and faint. */
  softSelector?: string;
  /** Class of the front canvas (snow cap and snowballs). */
  className?: string;
  /** Class of the back canvas (falling flakes). */
  backClassName?: string;
}

interface Flake {
  x: number;
  y: number;
  r: number;
  vy: number;
  sway: number;
  phase: number;
  alpha: number;
  sticks: boolean;
}

type BallState = 'resting' | 'held' | 'flying';

interface Ball {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Snow collected, in px²; the radius comes from it. */
  volume: number;
  state: BallState;
  bounces: number;
  spin: number;
  /** Uneven outline: how far each point sits from a true circle (1 = on it). */
  shape: number[];
  /** Small dents on the surface: angle, distance from the center, size. */
  dents: { angle: number; distance: number; size: number }[];
}

interface Zone {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface Bit {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  life: number;
}

interface Pile {
  left: number;
  top: number;
  width: number;
  radius: number;
  heights: Float32Array;
}

const PILE_STEP = 3; // px per pile column
const PILE_MAX = 16; // px of snow at most
const PILE_KEEP = 0.6; // px of snow that rolling never takes away
const FLAKE_SNOW = 1.7; // how much snow one settled flake adds
const MIN_SNOW_FOR_BALL = 2.5; // px of snow needed to start a snowball
const ROLL_FRICTION = 2.6; // how fast a pushed ball slows down
const PILE_OVERLAP = 3; // px the cap reaches down over the box's top edge
const GRAVITY = 1400; // px per s² for thrown snowballs and broken bits
const BALL_MIN_R = 4;
const BALL_MAX_R = 30;
const BALL_NEW_VOLUME = 120; // px² of a ball made by holding the mouse
const BALL_GROW = 900; // px² per second while holding the mouse
const SCOOP = 0.3; // px of snow taken per px the mouse rolls
const MAX_BALLS = 6;

// Places where a mouse press must keep its normal job (text, buttons, inputs...).
const NO_SNOWBALL =
  'a,button,input,textarea,select,label,summary,video,audio,img,svg,canvas,pre,code,table,' +
  '[role="button"],[role="dialog"],[role="menu"],[role="option"],[role="tab"],[contenteditable="true"],' +
  '.ws-composer,.upload-tray';
// Places where a press can never pick up a snowball.
const NEVER_GRAB =
  'a,button,input,textarea,select,label,[role="button"],[role="dialog"],[role="menu"],' +
  '[contenteditable="true"],.upload-tray';

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function isDarkTheme(): boolean {
  if (typeof document === 'undefined') return true;
  return document.documentElement.getAttribute('data-theme') === 'dark';
}

function hasOwnText(el: Element): boolean {
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim()) return true;
  }
  return false;
}

/** True when a mouse press on this element can start a new snowball. */
export function canStartSnowball(target: EventTarget | null, area: Element | null): boolean {
  if (!(target instanceof Element) || !area || !area.contains(target)) return false;
  if (target.closest(NO_SNOWBALL)) return false;
  return !hasOwnText(target);
}

export function ballRadius(volume: number): number {
  return Math.min(BALL_MAX_R, Math.sqrt(Math.max(0, volume) / Math.PI));
}

const BALL_POINTS = 34;

/** A random, uneven snowball surface: wide lumps, small bumps and a few dents. */
export function ballSurface(): Pick<Ball, 'shape' | 'dents'> {
  const waves = [2, 3, 5].map((count) => ({
    count,
    phase: Math.random() * Math.PI * 2,
    size: (0.03 + Math.random() * 0.03) / Math.sqrt(count),
  }));
  const shape = Array.from({ length: BALL_POINTS }, (_, i) => {
    const angle = (i / BALL_POINTS) * Math.PI * 2;
    const lumps = waves.reduce((sum, w) => sum + Math.sin(angle * w.count + w.phase) * w.size, 0);
    return 1 + lumps + (Math.random() - 0.5) * 0.1;
  });
  const dents = Array.from({ length: 11 }, () => ({
    angle: Math.random() * Math.PI * 2,
    distance: Math.sqrt(Math.random()) * 0.85,
    size: 0.1 + Math.random() * 0.14,
  }));
  return { shape, dents };
}

/** Draw the uneven outline of a ball as one smooth closed line. */
function traceBall(ctx: CanvasRenderingContext2D, b: Pick<Ball, 'x' | 'y' | 'spin' | 'shape'>, r: number) {
  const count = b.shape.length;
  const point = (i: number) => {
    const angle = ((i % count) / count) * Math.PI * 2 + b.spin;
    const distance = r * b.shape[i % count];
    return { x: b.x + Math.cos(angle) * distance, y: b.y + Math.sin(angle) * distance };
  };
  ctx.beginPath();
  for (let i = 0; i < count; i += 1) {
    const from = point(i);
    const to = point(i + 1);
    const middle = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
    if (i === 0) {
      const before = point(count - 1);
      ctx.moveTo((before.x + from.x) / 2, (before.y + from.y) / 2);
    }
    ctx.quadraticCurveTo(from.x, from.y, middle.x, middle.y);
  }
  ctx.closePath();
}

const SOFT_EDGE = 70; // px over which the snow turns from normal to blurry

/** 0 in the open, 1 inside a text area, and in between close to its edge. */
export function softnessAt(zones: Zone[], x: number, y: number): number {
  let soft = 0;
  for (const z of zones) {
    const dx = Math.max(z.left - x, 0, x - z.right);
    const dy = Math.max(z.top - y, 0, y - z.bottom);
    soft = Math.max(soft, 1 - Math.hypot(dx, dy) / SOFT_EDGE);
  }
  return soft;
}

/** Colors for the current theme: white snow on dark, icy blue snow on light so it can be seen. */
function paletteFor(dark: boolean) {
  return dark
    ? {
        flake: '255, 255, 255',
        strength: 1,
        snow: '#ebebeb',
        snowEdge: '#cfcfcf',
        grain: 'rgba(0, 0, 0, 0.09)',
        outline: null as string | null,
        shadow: 'rgba(0, 0, 0, 0.35)',
        dent: 'rgba(0, 0, 0, 0.13)',
        dentEdge: 'rgba(0, 0, 0, 0)',
      }
    : {
        flake: '92, 138, 208',
        strength: 1.5,
        snow: '#eef5ff',
        snowEdge: '#b3cef2',
        grain: 'rgba(92, 138, 208, 0.16)',
        outline: 'rgba(92, 138, 208, 0.6)',
        shadow: 'rgba(40, 80, 150, 0.24)',
        dent: 'rgba(92, 138, 208, 0.3)',
        dentEdge: 'rgba(92, 138, 208, 0)',
      };
}

/** Size of the soft flake picture that is scaled for every flake. */
const SPRITE = 32;

/** One soft, blurry flake. Drawing a picture is much cheaper than a live blur. */
function makeFlakeSprite(color: string): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const sprite = document.createElement('canvas');
  sprite.width = SPRITE;
  sprite.height = SPRITE;
  const g = sprite.getContext('2d');
  if (!g) return null;
  const half = SPRITE / 2;
  const soft = g.createRadialGradient(half, half, 0, half, half, half);
  soft.addColorStop(0, `rgba(${color}, 1)`);
  soft.addColorStop(0.45, `rgba(${color}, 0.85)`);
  soft.addColorStop(0.75, `rgba(${color}, 0.3)`);
  soft.addColorStop(1, `rgba(${color}, 0)`);
  g.fillStyle = soft;
  g.fillRect(0, 0, SPRITE, SPRITE);
  return sprite;
}

function makeFlake(width: number, height: number, anywhere: boolean): Flake {
  // Like real snow: many small far flakes, some in the middle, and a few close
  // ones that are bigger but out of focus, so they are the faintest.
  const depth = Math.random();
  const near = depth > 0.92;
  const middle = !near && depth > 0.6;
  const r = near ? 4.5 + Math.random() * 2.5 : middle ? 2.6 + Math.random() * 1.4 : 1.4 + Math.random() * 1;
  const alpha = near ? 0.3 + Math.random() * 0.15 : middle ? 0.7 + Math.random() * 0.25 : 0.5 + Math.random() * 0.3;
  return {
    x: Math.random() * width,
    y: anywhere ? Math.random() * height : -r * 2,
    r,
    // Bigger flakes fall a little faster, like real snow seen up close.
    vy: 22 + r * 9 + Math.random() * 12,
    sway: 8 + Math.random() * 16,
    phase: Math.random() * Math.PI * 2,
    alpha,
    // Some flakes settle on the chat input, the rest drift behind it.
    sticks: !near && Math.random() < 0.7,
  };
}

/** A small tile of faint dots that gives the snow a soft, packed look. */
function makeGrain(color: string): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const tile = document.createElement('canvas');
  tile.width = 96;
  tile.height = 96;
  const g = tile.getContext('2d');
  if (!g) return null;
  g.fillStyle = color;
  for (let i = 0; i < 260; i += 1) {
    const size = Math.random() < 0.8 ? 1 : 1.6;
    g.fillRect(Math.random() * 96, Math.random() * 96, size, size);
  }
  return tile;
}

export function Snowfall({
  density = 1.6,
  maxFlakes = 190,
  speed = 1,
  pileSelector = '.ws-composer',
  snowballs = true,
  softSelector = '.ws-chat__col, .ws-allchats, [data-snow-soft]',
  className,
  backClassName,
}: SnowfallProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const backRef = useRef<HTMLCanvasElement | null>(null);
  const [enabled, setEnabled] = useState(() => !prefersReducedMotion());

  // Follow the reduce-motion setting if the user changes it while the page is open.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setEnabled(!query.matches);
    query.addEventListener?.('change', onChange);
    return () => query.removeEventListener?.('change', onChange);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    const back = backRef.current;
    const backCtx = back?.getContext('2d');
    if (!canvas || !ctx || !back || !backCtx) return;
    const area = canvas.parentElement;

    let width = 0;
    let height = 0;
    let flakes: Flake[] = [];
    let balls: Ball[] = [];
    let bits: Bit[] = [];
    let pile: Pile | null = null;
    let frame = 0;
    let last = 0;
    let tick = 0;
    let colors = paletteFor(isDarkTheme());
    let sprite = makeFlakeSprite(colors.flake);
    let zones: Zone[] = [];
    let grain = makeGrain(colors.grain);
    let grainPattern: CanvasPattern | null = grain ? ctx.createPattern(grain, 'repeat') : null;

    let mouse: { x: number; y: number; t: number } | null = null;
    let held: Ball | null = null;
    let holdingNew = false;
    let trail: { x: number; y: number; t: number }[] = [];

    const toLocal = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      return { x: clientX - rect.left, y: clientY - rect.top };
    };

    // The canvas is as big as the window, so moving the sidebar or a side panel
    // never has to rebuild it (rebuilding is what made the snow blink). Only the
    // area the snow uses changes; the page clips anything outside it.
    let bufferW = 0;
    let bufferH = 0;
    let bufferDpr = 0;
    const resize = () => {
      const rect = area ? area.getBoundingClientRect() : canvas.getBoundingClientRect();
      width = Math.max(1, Math.floor(rect.width));
      height = Math.max(1, Math.floor(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const needW = Math.max(width, window.innerWidth);
      const needH = Math.max(height, window.innerHeight);
      if (needW > bufferW || needH > bufferH || dpr !== bufferDpr) {
        bufferW = needW;
        bufferH = needH;
        bufferDpr = dpr;
        for (const layer of [canvas, back]) {
          layer.width = Math.floor(bufferW * dpr);
          layer.height = Math.floor(bufferH * dpr);
          layer.style.width = `${bufferW}px`;
          layer.style.height = `${bufferH}px`;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        backCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      // Flakes outside a narrower area move back inside it.
      for (const f of flakes) if (f.x > width) f.x = Math.random() * width;

      const target = Math.min(maxFlakes, Math.round(((width * height) / 10000) * density));
      if (flakes.length > target) flakes = flakes.slice(0, target);
      while (flakes.length < target) flakes.push(makeFlake(width, height, true));
      updatePile();
    };

    // Where the text is right now. Scrolling moves it, so this is asked often.
    const updateZones = () => {
      zones = [];
      if (!area || !softSelector) return;
      const origin = canvas.getBoundingClientRect();
      area.querySelectorAll(softSelector).forEach((el) => {
        const rect = el.getBoundingClientRect();
        if (rect.width < 1 || rect.height < 1) return;
        zones.push({
          left: rect.left - origin.left,
          top: rect.top - origin.top,
          right: rect.right - origin.left,
          bottom: rect.bottom - origin.top,
        });
      });
    };

    // ---- the snow cap on the chat input -------------------------------------

    // The box starts clean; snow only comes from flakes that land on it.
    const freshHeights = (columns: number) => new Float32Array(columns);

    // Follow the chat input. If it only moved, keep the snow; if it changed width, stretch it.
    let boxEl: Element | null = null;
    let boxRadius = 16;
    const updatePile = () => {
      if (!boxEl || !boxEl.isConnected || tick % 60 === 0) {
        const nextBox = pileSelector ? document.querySelector(pileSelector) : null;
        if (nextBox !== boxEl) {
          boxEl = nextBox;
          boxRadius = boxEl ? parseFloat(getComputedStyle(boxEl).borderTopLeftRadius) || 16 : 16;
        }
      }
      const box = boxEl;
      if (!box || !area?.contains(box)) {
        pile = null;
        return;
      }
      const rect = box.getBoundingClientRect();
      if (rect.width < 40) {
        pile = null;
        return;
      }
      const { x, y } = toLocal(rect.left, rect.top);
      const radius = boxRadius;
      const columns = Math.max(2, Math.ceil(rect.width / PILE_STEP) + 1);
      if (!pile) {
        pile = { left: x, top: y, width: rect.width, radius, heights: freshHeights(columns) };
        return;
      }
      const dy = y - pile.top;
      if (pile.heights.length !== columns) {
        const old = pile.heights;
        const next = new Float32Array(columns);
        for (let col = 0; col < columns; col += 1) {
          next[col] = old[Math.min(old.length - 1, Math.round((col / (columns - 1)) * (old.length - 1)))];
        }
        pile.heights = next;
      }
      // Snowballs resting on the cap move with it.
      const dx = x - pile.left;
      if (dy || dx) {
        for (const b of balls) {
          if (b.state !== 'resting') continue;
          b.y += dy;
          b.x += dx;
        }
      }
      pile.left = x;
      pile.top = y;
      pile.width = rect.width;
      pile.radius = radius;
    };

    /** The box's top edge at this x, following its rounded corners. */
    const edgeAt = (p: Pile, x: number) => {
      const dx = Math.min(x - p.left, p.left + p.width - x);
      if (dx >= p.radius) return p.top;
      const d = Math.max(0, dx);
      const r = p.radius;
      return p.top + r - Math.sqrt(Math.max(0, r * r - (r - d) * (r - d)));
    };

    /** How much of the snow can sit here: none at the very ends, full past the corners. */
    const taper = (p: Pile, x: number) => {
      const dx = Math.min(x - p.left, p.left + p.width - x);
      // A rounded end, like a pillow of snow resting on the corner.
      const t = Math.max(0, Math.min(1, dx / (p.radius * 0.75)));
      return Math.sqrt(1 - (1 - t) * (1 - t));
    };

    const columnOf = (p: Pile, x: number) => Math.round((x - p.left) / PILE_STEP);

    const surfaceAt = (p: Pile, x: number) => {
      const col = columnOf(p, x);
      if (col < 0 || col >= p.heights.length) return null;
      return edgeAt(p, x) - p.heights[col] * taper(p, x);
    };

    const addToPile = (p: Pile, x: number, amount: number, spread: number) => {
      const center = columnOf(p, x);
      for (let d = -spread; d <= spread; d += 1) {
        const col = center + d;
        if (col < 0 || col >= p.heights.length) continue;
        const share = amount * (1 - Math.abs(d) / (spread + 1));
        p.heights[col] = Math.min(PILE_MAX, p.heights[col] + share);
      }
    };

    /** Take snow from under the ball; returns the px² collected. */
    const scoop = (p: Pile, x: number, reach: number, depth: number) => {
      const center = columnOf(p, x);
      const span = Math.max(3, Math.round((reach * 1.6) / PILE_STEP));
      let taken = 0;
      for (let d = -span; d <= span; d += 1) {
        const col = center + d;
        if (col < 0 || col >= p.heights.length) continue;
        const want = depth * (1 - Math.abs(d) / (span + 1));
        const got = Math.max(0, Math.min(p.heights[col] - PILE_KEEP, want));
        p.heights[col] -= got;
        taken += got * PILE_STEP;
      }
      return taken;
    };

    // Soften sharp steps so the cap keeps a smooth, packed look.
    const smoothPile = (p: Pile) => {
      const h = p.heights;
      for (let col = 1; col < h.length - 1; col += 1) {
        const avg = (h[col - 1] + h[col + 1]) / 2;
        if (Math.abs(h[col] - avg) > 0.5) h[col] += (avg - h[col]) * 0.2;
      }
    };

    const fillSnow = (path: () => void, withShadow: boolean, fill: string | CanvasGradient = colors.snow) => {
      ctx.save();
      if (withShadow) {
        ctx.shadowColor = colors.shadow;
        ctx.shadowBlur = 6;
        ctx.shadowOffsetY = 1;
      }
      path();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.restore();
      if (grainPattern) {
        path();
        ctx.fillStyle = grainPattern;
        ctx.fill();
      }
      if (colors.outline) {
        path();
        ctx.strokeStyle = colors.outline;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    };

    const drawPile = (p: Pile) => {
      const columns = p.heights.length;
      const points: { x: number; y: number }[] = [];
      for (let col = 0; col < columns; col += 1) {
        const x = Math.min(p.left + p.width, p.left + col * PILE_STEP);
        points.push({ x, y: edgeAt(p, x) - p.heights[col] * taper(p, x) });
      }
      const path = () => {
        ctx.beginPath();
        ctx.moveTo(points[0].x, points[0].y);
        for (let i = 1; i < points.length - 1; i += 1) {
          const mx = (points[i].x + points[i + 1].x) / 2;
          const my = (points[i].y + points[i + 1].y) / 2;
          ctx.quadraticCurveTo(points[i].x, points[i].y, mx, my);
        }
        ctx.lineTo(points[points.length - 1].x, points[points.length - 1].y);
        // Bottom edge: follow the box's top edge a little inside it.
        for (let i = points.length - 1; i >= 0; i -= 1) {
          ctx.lineTo(points[i].x, edgeAt(p, points[i].x) + PILE_OVERLAP);
        }
        ctx.closePath();
      };
      // Lighter on top, a little shaded underneath, like packed snow.
      let highest = p.top;
      for (const pt of points) highest = Math.min(highest, pt.y);
      const shade = ctx.createLinearGradient(0, highest, 0, p.top + PILE_OVERLAP);
      shade.addColorStop(0, colors.snow);
      shade.addColorStop(0.55, colors.snow);
      shade.addColorStop(1, colors.snowEdge);
      fillSnow(path, true, shade);
    };

    // ---- snowballs -----------------------------------------------------------

    const drawBall = (b: Ball) => {
      const r = ballRadius(b.volume);
      if (r < BALL_MIN_R) return;
      const path = () => traceBall(ctx, b, r);
      ctx.save();
      ctx.shadowColor = colors.shadow;
      ctx.shadowBlur = 8;
      ctx.shadowOffsetY = 2;
      path();
      const shade = ctx.createRadialGradient(b.x - r * 0.35, b.y - r * 0.4, r * 0.1, b.x, b.y, r);
      shade.addColorStop(0, colors.snow);
      shade.addColorStop(0.75, colors.snow);
      shade.addColorStop(1, colors.snowEdge);
      ctx.fillStyle = shade;
      ctx.fill();
      ctx.restore();
      if (grainPattern) {
        ctx.save();
        ctx.translate(b.x, b.y);
        ctx.rotate(b.spin);
        traceBall(ctx, { x: 0, y: 0, spin: 0, shape: b.shape }, r);
        ctx.fillStyle = grainPattern;
        ctx.fill();
        ctx.restore();
      }
      // Soft dents that turn with the ball, so it looks packed by hand.
      ctx.save();
      path();
      ctx.clip();
      for (const dent of b.dents) {
        const angle = dent.angle + b.spin;
        const x = b.x + Math.cos(angle) * dent.distance * r;
        const y = b.y + Math.sin(angle) * dent.distance * r;
        const size = dent.size * r;
        const hollow = ctx.createRadialGradient(x, y, 0, x, y, size);
        hollow.addColorStop(0, colors.dent);
        hollow.addColorStop(1, colors.dentEdge);
        ctx.fillStyle = hollow;
        ctx.fillRect(x - size, y - size, size * 2, size * 2);
      }
      ctx.restore();
      if (colors.outline) {
        path();
        ctx.strokeStyle = colors.outline;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    };

    const burst = (x: number, y: number, size: number) => {
      const count = Math.round(6 + size * 1.2);
      for (let i = 0; i < count; i += 1) {
        const angle = -Math.PI * Math.random();
        const power = 80 + Math.random() * 220;
        bits.push({
          x,
          y,
          vx: Math.cos(angle) * power,
          vy: Math.sin(angle) * power,
          r: 0.8 + Math.random() * 1.8,
          life: 0.6 + Math.random() * 0.6,
        });
      }
    };

    const addBall = (ball: Ball) => {
      balls.push(ball);
      // Too many snowballs: the oldest one breaks.
      while (balls.length > MAX_BALLS) {
        const old = balls.shift();
        if (old) burst(old.x, old.y, ballRadius(old.volume));
      }
    };

    /** Is the mouse touching the snow cap here? */
    const touchingCap = (p: Pile, x: number, y: number, extra: number) => {
      const top = surfaceAt(p, x);
      if (top === null) return false;
      return y >= top - 6 - extra && y <= edgeAt(p, x) + 6;
    };

    const ballUnder = (x: number, y: number) => {
      for (let i = balls.length - 1; i >= 0; i -= 1) {
        const b = balls[i];
        const r = ballRadius(b.volume);
        if (Math.hypot(b.x - x, b.y - y) <= r + 5) return b;
      }
      return null;
    };

    const snowAt = (p: Pile, x: number) => {
      const col = columnOf(p, x);
      return col < 0 || col >= p.heights.length ? 0 : p.heights[col] * taper(p, x);
    };

    // The mouse touches the snow: push a ball that is in the way, or start a new one.
    const push = (x: number, y: number, mvx: number) => {
      if (!pile || held) return;
      for (const b of balls) {
        if (b.state !== 'resting') continue;
        const r = ballRadius(b.volume);
        if (Math.abs(x - b.x) > r + 2 || y < b.y - r - 2 || y > b.y + r + 8) continue;
        // Push it away from the side the mouse comes from.
        const offset = b.x - x;
        let side: number;
        if (Math.abs(mvx) > 30) {
          // Moving away from the ball does not pull it along.
          if (Math.abs(offset) > r * 0.3 && Math.sign(offset) !== Math.sign(mvx)) continue;
          side = Math.sign(mvx);
        } else {
          side = Math.sign(offset) || 1;
        }
        b.x = x + side * (r + 1);
        // Roll a little faster than the mouse so the ball stays in front of it.
        const speedNow = Math.min(1100, Math.max(60, Math.abs(mvx) * 1.15));
        if (Math.sign(b.vx) !== side || Math.abs(b.vx) < speedNow) b.vx = side * speedNow;
        return;
      }
      if (Math.abs(mvx) < 40 || !touchingCap(pile, x, y, 0)) return;
      if (snowAt(pile, x) < MIN_SNOW_FOR_BALL) return;
      // One snowball at a time near the mouse.
      if (balls.some((b) => b.state === 'resting' && Math.abs(b.x - x) < ballRadius(b.volume) + 160)) return;
      const side = Math.sign(mvx);
      addBall({ x: x + side * 4, y, vx: side * Math.min(600, Math.abs(mvx)), vy: 0, volume: 40, state: 'resting', bounces: 0, spin: 0, ...ballSurface() });
    };

    // A ball on the snow: roll on, slow down, pick up snow, fall off at the ends.
    const rollOnSnow = (b: Ball, dt: number) => {
      if (!pile) {
        b.state = 'flying';
        return;
      }
      const r = ballRadius(b.volume);
      const before = b.x;
      b.x += b.vx * dt;
      b.vx *= Math.exp(-ROLL_FRICTION * dt);
      if (Math.abs(b.vx) < 4) b.vx = 0;
      const moved = Math.abs(b.x - before);
      b.spin += (b.x - before) / Math.max(4, r);
      if (moved > 0 && r < BALL_MAX_R) {
        b.volume += scoop(pile, b.x, r * 0.8 + 5, moved * SCOOP);
      }
      const leftEnd = pile.left + r * 0.3;
      const rightEnd = pile.left + pile.width - r * 0.3;
      if (b.x < leftEnd || b.x > rightEnd) {
        // Off the edge: it drops down beside the box.
        b.state = 'flying';
        b.vx = (b.x < leftEnd ? -1 : 1) * Math.max(70, Math.abs(b.vx));
        b.vy = 0;
        b.bounces = 0;
        return;
      }
      const top = surfaceAt(pile, b.x);
      if (top === null) {
        b.state = 'flying';
        return;
      }
      const goal = top - r * 0.82;
      b.y += (goal - b.y) * Math.min(1, dt * 18);
    };

    // ---- main loop ------------------------------------------------------------

    const draw = (now: number) => {
      const dt = last ? Math.min((now - last) / 1000, 0.05) : 0;
      last = now;
      tick += 1;
      updatePile();
      if (pile && tick % 6 === 0) smoothPile(pile);
      ctx.clearRect(0, 0, bufferW, bufferH);
      backCtx.clearRect(0, 0, bufferW, bufferH);
      if (tick % 10 === 1) updateZones();

      // Falling flakes, behind the page.
      for (const f of flakes) {
        f.y += f.vy * speed * dt;
        f.phase += dt * 0.8;
        const x = f.x + Math.sin(f.phase) * f.sway;
        if (pile && f.sticks) {
          const top = surfaceAt(pile, x);
          if (top !== null && f.y + f.r >= top && f.y - f.vy * speed * dt <= top + 2) {
            addToPile(pile, x, f.r * FLAKE_SNOW * 0.4, 6);
            Object.assign(f, makeFlake(width, height, false));
            continue;
          }
        }
        if (f.y - f.r > height) {
          Object.assign(f, makeFlake(width, height, false));
          continue;
        }
        if (!sprite) continue;
        // Near text the same flake is bigger and fainter, which reads as blur.
        const soft = softnessAt(zones, x, f.y);
        const size = f.r * (1 + soft * 0.8);
        backCtx.globalAlpha = Math.min(1, f.alpha * colors.strength) * (1 - soft * 0.8);
        backCtx.drawImage(sprite, x - size, f.y - size, size * 2, size * 2);
      }

      if (pile) drawPile(pile);

      if (held && holdingNew) held.volume = Math.min(Math.PI * BALL_MAX_R ** 2, held.volume + BALL_GROW * dt);

      const keep: Ball[] = [];
      for (const b of balls) {
        const r = ballRadius(b.volume);
        if (b.state === 'resting') {
          rollOnSnow(b, dt);
        } else if (b.state === 'flying') {
          b.vy += GRAVITY * dt;
          b.x += b.vx * dt;
          b.y += b.vy * dt;
          b.spin += (b.vx * dt) / Math.max(6, r);
          let broke = false;
          if (b.x - r < 0 || b.x + r > width) {
            b.x = Math.min(width - r, Math.max(r, b.x));
            b.vx *= -0.55;
            b.bounces += 1;
          }
          if (b.y - r < 0) {
            b.y = r;
            b.vy *= -0.4;
          }
          const top = pile ? surfaceAt(pile, b.x) : null;
          if (pile && top !== null && b.vy > 0 && b.y + r * 0.82 >= top && b.y - r < pile.top + 24) {
            if (b.vy < 380 && Math.abs(b.vx) < 380 && b.x > pile.left + r && b.x < pile.left + pile.width - r) {
              // A gentle landing: it stays on the snow.
              b.state = 'resting';
              b.vx = 0;
              b.vy = 0;
            } else {
              addToPile(pile, b.x, r * 0.5, Math.round(r / 2) + 2);
              burst(b.x, top, r);
              broke = true;
            }
          } else if (b.y + r >= height) {
            b.y = height - r;
            b.vy *= -0.35;
            b.vx *= 0.7;
            b.bounces += 1;
            if (Math.abs(b.vy) < 120) broke = true;
          }
          if (b.bounces > 3) broke = true;
          if (broke) {
            if (!(pile && top !== null)) burst(b.x, b.y, r);
            continue;
          }
        }
        drawBall(b);
        keep.push(b);
      }
      balls = keep;

      // Broken snowball bits.
      bits = bits.filter((s) => {
        s.life -= dt;
        if (s.life <= 0) return false;
        s.vy += GRAVITY * 0.6 * dt;
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${colors.flake}, ${Math.min(1, s.life * 1.4)})`;
        ctx.fill();
        return true;
      });

      frame = window.requestAnimationFrame(draw);
    };

    const start = () => {
      if (frame) return;
      last = 0;
      frame = window.requestAnimationFrame(draw);
    };
    const stop = () => {
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0;
    };
    const onVisibility = () => (document.hidden ? stop() : start());

    // ---- mouse ----------------------------------------------------------------

    const onPointerDown = (event: PointerEvent) => {
      if (!snowballs || event.button !== 0 || event.pointerType !== 'mouse') return;
      const target = event.target;
      if (!(target instanceof Element) || !area?.contains(target)) return;
      const { x, y } = toLocal(event.clientX, event.clientY);
      const hit = target.closest(NEVER_GRAB) ? null : ballUnder(x, y);
      if (hit) {
        held = hit;
        holdingNew = false;
      } else if (canStartSnowball(target, area)) {
        held = { x, y, vx: 0, vy: 0, volume: BALL_NEW_VOLUME, state: 'held', bounces: 0, spin: 0, ...ballSurface() };
        holdingNew = true;
        addBall(held);
      } else {
        return;
      }
      held.state = 'held';
      held.x = x;
      held.y = y;
      trail = [{ x, y, t: performance.now() }];
      event.preventDefault();
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!snowballs || event.pointerType !== 'mouse') return;
      const { x, y } = toLocal(event.clientX, event.clientY);
      const now = performance.now();
      const seconds = mouse ? Math.max(0.008, (now - mouse.t) / 1000) : 1;
      const mvx = mouse ? Math.max(-1500, Math.min(1500, (x - mouse.x) / seconds)) : 0;
      mouse = { x, y, t: now };
      if (held) {
        held.x = x;
        held.y = y;
        trail.push({ x, y, t: now });
        trail = trail.filter((p) => now - p.t < 90);
        return;
      }
      push(x, y, mvx);
    };

    const onPointerUp = () => {
      if (!held) return;
      const first = trail[0];
      const lastPoint = trail[trail.length - 1];
      const seconds = first && lastPoint ? Math.max(0.016, (lastPoint.t - first.t) / 1000) : 1;
      held.vx = first && lastPoint ? Math.max(-2500, Math.min(2500, (lastPoint.x - first.x) / seconds)) : 0;
      held.vy = first && lastPoint ? Math.max(-2500, Math.min(2500, (lastPoint.y - first.y) / seconds)) : 0;
      held.state = 'flying';
      held.bounces = 0;
      held = null;
      holdingNew = false;
      trail = [];
    };

    const onPointerLeave = () => {
      mouse = null;
    };

    // Switch colors with the light and dark theme.
    const themeObserver = new MutationObserver(() => {
      colors = paletteFor(isDarkTheme());
      sprite = makeFlakeSprite(colors.flake);
      grain = makeGrain(colors.grain);
      grainPattern = grain ? ctx.createPattern(grain, 'repeat') : null;
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    if (resizeObserver && area) resizeObserver.observe(area);
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    document.documentElement.addEventListener('pointerleave', onPointerLeave);

    resize();
    start();

    return () => {
      stop();
      themeObserver.disconnect();
      resizeObserver?.disconnect();
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      document.documentElement.removeEventListener('pointerleave', onPointerLeave);
    };
  }, [enabled, density, maxFlakes, speed, pileSelector, softSelector, snowballs]);

  if (!enabled) return null;
  return (
    <>
      <canvas ref={backRef} aria-hidden="true" data-testid="snowfall-back" className={backClassName} />
      <canvas ref={canvasRef} aria-hidden="true" data-testid="snowfall" className={className} />
    </>
  );
}

export default Snowfall;
