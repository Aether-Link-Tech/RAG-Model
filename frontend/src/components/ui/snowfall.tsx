import { useEffect, useRef, useState } from 'react';

// Soft falling snow drawn on a canvas behind the workspace pages.
// It never takes clicks, pauses when the tab is hidden and is turned off
// for people who ask their system to reduce motion.

export interface SnowfallProps {
  /** Flakes per 10 000 px² of screen; the total is capped by maxFlakes. */
  density?: number;
  /** Upper limit on the number of flakes. */
  maxFlakes?: number;
  /** Fall speed multiplier; 1 is a calm snowfall. */
  speed?: number;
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
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function isDarkTheme(): boolean {
  if (typeof document === 'undefined') return true;
  return document.documentElement.getAttribute('data-theme') === 'dark';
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
  };
}

export function Snowfall({ density = 0.9, maxFlakes = 140, speed = 1, className }: SnowfallProps) {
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

    let width = 0;
    let height = 0;
    let flakes: Flake[] = [];
    let frame = 0;
    let last = 0;
    let color = isDarkTheme() ? '255, 255, 255' : '100, 116, 139';

    const resize = () => {
      const parent = canvas.parentElement;
      const rect = parent ? parent.getBoundingClientRect() : canvas.getBoundingClientRect();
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

    const draw = (now: number) => {
      const dt = last ? Math.min((now - last) / 1000, 0.05) : 0;
      last = now;
      ctx.clearRect(0, 0, width, height);
      for (const f of flakes) {
        f.y += f.vy * speed * dt;
        f.phase += dt * 0.8;
        const x = f.x + Math.sin(f.phase) * f.sway;
        if (f.y - f.r > height) {
          Object.assign(f, makeFlake(width, height, false));
          continue;
        }
        ctx.beginPath();
        ctx.arc(x, f.y, f.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${color}, ${f.alpha})`;
        ctx.fill();
      }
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

    // Light grey flakes on the light theme, white on the dark theme.
    const themeObserver = new MutationObserver(() => {
      color = isDarkTheme() ? '255, 255, 255' : '100, 116, 139';
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    if (resizeObserver && canvas.parentElement) resizeObserver.observe(canvas.parentElement);
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', onVisibility);

    resize();
    start();

    return () => {
      stop();
      themeObserver.disconnect();
      resizeObserver?.disconnect();
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [enabled, density, maxFlakes, speed]);

  if (!enabled) return null;
  return <canvas ref={canvasRef} aria-hidden="true" data-testid="snowfall" className={className} />;
}

export default Snowfall;
