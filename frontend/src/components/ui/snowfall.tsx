import { useEffect, useRef, useState } from 'react';

// Soft falling snow drawn on a canvas over the workspace pages.
// - Flakes drift over the page and the chat input, and some settle on top of
//   the chat input box (the element matched by `pileSelector`) and melt slowly.
// - Press and hold the mouse on an empty part of the page to make a snowball,
//   then drag and let go to throw it. It bounces and breaks into snow.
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
  /** Allow making and throwing snowballs with the mouse. */
  snowballs?: boolean;
  className?: string;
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

interface Ball {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  held: boolean;
  bounces: number;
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
  heights: Float32Array;
}

const PILE_STEP = 3; // px per pile column
const PILE_MAX = 9; // px of snow at most
const PILE_MELT = 0.04; // px per second
const GRAVITY = 1400; // px per s² for snowballs and broken bits
const BALL_MIN = 5;
const BALL_MAX = 18;
const BALL_GROW = 14; // px of radius per second while held

// Places where a mouse press must keep its normal job (text, buttons, inputs...).
const NO_SNOWBALL =
  'a,button,input,textarea,select,label,summary,video,audio,img,svg,canvas,pre,code,table,' +
  '[role="button"],[role="dialog"],[role="menu"],[role="option"],[role="tab"],[contenteditable="true"],' +
  '.ws-composer,.upload-tray';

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

/** True when a mouse press on this element can start a snowball. */
export function canStartSnowball(target: EventTarget | null, area: Element | null): boolean {
  if (!(target instanceof Element) || !area || !area.contains(target)) return false;
  if (target.closest(NO_SNOWBALL)) return false;
  return !hasOwnText(target);
}

function makeFlake(width: number, height: number, anywhere: boolean): Flake {
  const r = 0.8 + Math.random() * 2.2;
  return {
    x: Math.random() * width,
    y: anywhere ? Math.random() * height : -r * 2,
    r,
    // Bigger flakes fall a little faster, like real snow seen up close.
    vy: 18 + r * 14 + Math.random() * 10,
    sway: 6 + Math.random() * 14,
    phase: Math.random() * Math.PI * 2,
    alpha: 0.35 + Math.random() * 0.5,
    // Some flakes settle on the chat input, the rest drift over it.
    sticks: Math.random() < 0.7,
  };
}

export function Snowfall({
  density = 0.9,
  maxFlakes = 140,
  speed = 1,
  pileSelector = '.ws-composer',
  snowballs = true,
  className,
}: SnowfallProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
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
    if (!canvas || !ctx) return;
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
    let rgb = isDarkTheme() ? '255, 255, 255' : '100, 116, 139';

    // Recent pointer positions of the held snowball, used for the throw speed.
    let held: Ball | null = null;
    let trail: { x: number; y: number; t: number }[] = [];

    const toLocal = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      return { x: clientX - rect.left, y: clientY - rect.top };
    };

    const resize = () => {
      const rect = area ? area.getBoundingClientRect() : canvas.getBoundingClientRect();
      width = Math.max(1, Math.floor(rect.width));
      height = Math.max(1, Math.floor(rect.height));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const target = Math.min(maxFlakes, Math.round(((width * height) / 10000) * density));
      if (flakes.length > target) flakes = flakes.slice(0, target);
      while (flakes.length < target) flakes.push(makeFlake(width, height, true));
    };

    // Keep the snow pile lined up with the chat input; start over if it moved.
    const updatePile = () => {
      const box = pileSelector ? document.querySelector(pileSelector) : null;
      if (!box || !area?.contains(box)) {
        pile = null;
        return;
      }
      const rect = box.getBoundingClientRect();
      const { x, y } = toLocal(rect.left, rect.top);
      const columns = Math.max(1, Math.ceil(rect.width / PILE_STEP));
      if (
        pile &&
        Math.abs(pile.left - x) < 1 &&
        Math.abs(pile.top - y) < 1 &&
        pile.heights.length === columns
      ) {
        return;
      }
      pile = { left: x, top: y, width: rect.width, heights: new Float32Array(columns) };
    };

    // Highest the pile may be at this column: lower near the rounded corners.
    const pileCap = (p: Pile, col: number) => {
      const fromEdge = Math.min(col, p.heights.length - 1 - col) * PILE_STEP;
      return PILE_MAX * Math.min(1, fromEdge / 22);
    };

    const addToPile = (p: Pile, x: number, amount: number, spread: number) => {
      const center = Math.round((x - p.left) / PILE_STEP);
      for (let d = -spread; d <= spread; d += 1) {
        const col = center + d;
        if (col < 0 || col >= p.heights.length) continue;
        const share = amount * (1 - Math.abs(d) / (spread + 1));
        p.heights[col] = Math.min(pileCap(p, col), p.heights[col] + share);
      }
    };

    const surfaceAt = (p: Pile, x: number) => {
      const col = Math.round((x - p.left) / PILE_STEP);
      if (col < 0 || col >= p.heights.length) return null;
      return p.top - p.heights[col];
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

    const drawPile = (p: Pile) => {
      ctx.beginPath();
      ctx.moveTo(p.left, p.top + 1);
      for (let col = 0; col < p.heights.length; col += 1) {
        ctx.lineTo(p.left + col * PILE_STEP, p.top + 1 - p.heights[col]);
      }
      ctx.lineTo(p.left + p.width, p.top + 1);
      ctx.closePath();
      ctx.fillStyle = `rgba(${rgb}, 0.85)`;
      ctx.fill();
    };

    const draw = (now: number) => {
      const dt = last ? Math.min((now - last) / 1000, 0.05) : 0;
      last = now;
      tick += 1;
      if (tick % 15 === 1) updatePile();
      ctx.clearRect(0, 0, width, height);

      // Falling flakes.
      for (const f of flakes) {
        f.y += f.vy * speed * dt;
        f.phase += dt * 0.8;
        const x = f.x + Math.sin(f.phase) * f.sway;
        if (pile && f.sticks) {
          const top = surfaceAt(pile, x);
          if (top !== null && f.y + f.r >= top && f.y - f.vy * speed * dt <= top + 2) {
            addToPile(pile, x, f.r * 1.1, 3);
            Object.assign(f, makeFlake(width, height, false));
            continue;
          }
        }
        if (f.y - f.r > height) {
          Object.assign(f, makeFlake(width, height, false));
          continue;
        }
        ctx.beginPath();
        ctx.arc(x, f.y, f.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${rgb}, ${f.alpha})`;
        ctx.fill();
      }

      // Snow resting on the chat input, melting slowly.
      if (pile) {
        for (let col = 0; col < pile.heights.length; col += 1) {
          pile.heights[col] = Math.max(0, pile.heights[col] - PILE_MELT * dt);
        }
        drawPile(pile);
      }

      // Snowballs: grow while held, fly with gravity, bounce, then break.
      const keep: Ball[] = [];
      for (const b of balls) {
        if (b.held) {
          b.r = Math.min(BALL_MAX, b.r + BALL_GROW * dt);
        } else {
          b.vy += GRAVITY * dt;
          b.x += b.vx * dt;
          b.y += b.vy * dt;
          let broke = false;
          if (b.x - b.r < 0 || b.x + b.r > width) {
            b.x = Math.min(width - b.r, Math.max(b.r, b.x));
            b.vx *= -0.55;
            b.bounces += 1;
          }
          if (b.y - b.r < 0) {
            b.y = b.r;
            b.vy *= -0.4;
          }
          const top = pile ? surfaceAt(pile, b.x) : null;
          if (pile && top !== null && b.vy > 0 && b.y + b.r >= top && b.y - b.r < pile.top + 20) {
            addToPile(pile, b.x, b.r * 0.9, Math.round(b.r / 2) + 2);
            burst(b.x, top, b.r);
            broke = true;
          } else if (b.y + b.r >= height) {
            b.y = height - b.r;
            b.vy *= -0.35;
            b.vx *= 0.7;
            b.bounces += 1;
            if (Math.abs(b.vy) < 120) broke = true;
          }
          if (b.bounces > 3) broke = true;
          if (broke) {
            if (!pile || top === null) burst(b.x, b.y, b.r);
            continue;
          }
        }
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${rgb}, 0.95)`;
        ctx.fill();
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
        ctx.fillStyle = `rgba(${rgb}, ${Math.min(1, s.life * 1.4)})`;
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

    const onPointerDown = (event: PointerEvent) => {
      if (!snowballs || event.button !== 0 || event.pointerType !== 'mouse') return;
      if (!canStartSnowball(event.target, area)) return;
      const { x, y } = toLocal(event.clientX, event.clientY);
      held = { x, y, vx: 0, vy: 0, r: BALL_MIN, held: true, bounces: 0 };
      balls.push(held);
      trail = [{ x, y, t: performance.now() }];
      event.preventDefault();
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!held) return;
      const { x, y } = toLocal(event.clientX, event.clientY);
      held.x = x;
      held.y = y;
      const now = performance.now();
      trail.push({ x, y, t: now });
      trail = trail.filter((p) => now - p.t < 90);
    };
    const onPointerUp = () => {
      if (!held) return;
      const first = trail[0];
      const lastPoint = trail[trail.length - 1];
      const seconds = first && lastPoint ? Math.max(0.016, (lastPoint.t - first.t) / 1000) : 1;
      if (first && lastPoint) {
        held.vx = Math.max(-2500, Math.min(2500, (lastPoint.x - first.x) / seconds));
        held.vy = Math.max(-2500, Math.min(2500, (lastPoint.y - first.y) / seconds));
      }
      held.held = false;
      held = null;
      trail = [];
    };

    // Light grey snow on the light theme, white on the dark theme.
    const themeObserver = new MutationObserver(() => {
      rgb = isDarkTheme() ? '255, 255, 255' : '100, 116, 139';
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
    };
  }, [enabled, density, maxFlakes, speed, pileSelector, snowballs]);

  if (!enabled) return null;
  return <canvas ref={canvasRef} aria-hidden="true" data-testid="snowfall" className={className} />;
}

export default Snowfall;
