"use client";

import * as React from "react";
import { motion, useReducedMotion } from "motion/react";
import { cn } from "@/lib/utils";

/**
 * Deterministic PRNG (Mulberry32) used to derive default pulse durations from
 * `seed` so server-rendered markup and client hydration always agree.
 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export interface AnimatedBeam02Props {
  /** Ref to the positioned (`relative`) parent container. */
  containerRef: React.RefObject<HTMLElement | null>;
  /** Ref to the source endpoint element inside `containerRef`. */
  fromRef: React.RefObject<HTMLElement | null>;
  /** Ref to the destination endpoint element inside `containerRef`. */
  toRef: React.RefObject<HTMLElement | null>;
  /** Vertical curve offset in pixels (positive curves upward, negative downward). */
  curvature?: number;
  /** Reverses the traveling pulse direction from `toRef` toward `fromRef`. */
  reverse?: boolean;
  /**
   * Optional plain base stroke color. When omitted, a theme-aware layered glass
   * fibre is rendered with default `pathOpacity` of `1`; when provided, a plain
   * line is drawn with default `pathOpacity` of `0.2`.
   */
  pathColor?: string;
  /** Base fibre stroke width in pixels. */
  pathWidth?: number;
  /** Base fibre opacity (0 to 1). Defaults to `0.2` when `pathColor` is set, otherwise `1`. */
  pathOpacity?: number;
  /** Leading chromatic color for light packets and arrival bloom. */
  gradientStartColor?: string;
  /** Trailing chromatic dispersion color for packet tails and outer bloom halo. */
  gradientStopColor?: string;
  /** Initial delay before the pulse cycle starts in seconds. */
  delay?: number;
  /**
   * Cycle duration in seconds. When omitted, computed deterministically from
   * `mulberry32(seed) * 3 + 4`.
   */
  duration?: number;
  /** Number of evenly spaced light packets along the fibre (1–12). */
  pulses?: number;
  /** Relative length of the dispersing chromatic tail (0.05–0.9). */
  tail?: number;
  /** Intensity of the optical glow and arrival bloom (0–1). */
  glow?: number;
  /** Deterministic seed used when `duration` is not explicitly provided. */
  seed?: number;
  /** Fine-tune horizontal anchor offset on `fromRef` in pixels. */
  startXOffset?: number;
  /** Fine-tune vertical anchor offset on `fromRef` in pixels. */
  startYOffset?: number;
  /** Fine-tune horizontal anchor offset on `toRef` in pixels. */
  endXOffset?: number;
  /** Fine-tune vertical anchor offset on `toRef` in pixels. */
  endYOffset?: number;
  /** Optional SVG className override. */
  className?: string;
}

export interface AnimatedBeam02NodeProps
  extends React.HTMLAttributes<HTMLDivElement> {
  /** Visual size preset for endpoint nodes. */
  size?: "sm" | "default" | "lg";
}

/**
 * Elevated endpoint container designed to sit cleanly above `AnimatedBeam02`
 * fibre paths and arrival blooms.
 */
export const AnimatedBeam02Node = React.forwardRef<
  HTMLDivElement,
  AnimatedBeam02NodeProps
>(function AnimatedBeam02Node(
  { className, size = "default", children, ...props },
  ref
) {
  return (
    <div
      ref={ref}
      className={cn(
        "relative z-10 flex shrink-0 items-center justify-center rounded-2xl border border-border bg-card text-foreground shadow-xs transition-[border-color,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none [@media(hover:hover)_and_(pointer:fine)]:hover:border-foreground/30",
        size === "sm" && "size-10 rounded-xl p-2",
        size === "default" && "size-12 p-2.5",
        size === "lg" && "size-14 p-3",
        className
      )}
      {...props}
    >
      {children}
    </div>
  );
});

interface BeamGeometry {
  pathD: string;
  travelPathD: string;
  destX: number;
  destY: number;
  width: number;
  height: number;
}

const EMPTY_GEOMETRY: BeamGeometry = {
  pathD: "",
  travelPathD: "",
  destX: 0,
  destY: 0,
  width: 0,
  height: 0,
};

/**
 * Theme-aware fibre-optic connector between two DOM refs. A light packet with
 * a dispersing chromatic tail glides along a glass fibre curve and blooms
 * behind the destination node upon arrival.
 */
export function AnimatedBeam02({
  containerRef,
  fromRef,
  toRef,
  curvature = 0,
  reverse = false,
  pathColor,
  pathWidth = 2,
  pathOpacity,
  gradientStartColor = "var(--beam-start, var(--accent))",
  gradientStopColor = "var(--beam-stop, #a855f7)",
  delay = 0,
  duration,
  pulses = 1,
  tail = 0.35,
  glow = 0.6,
  seed = 1,
  startXOffset = 0,
  startYOffset = 0,
  endXOffset = 0,
  endYOffset = 0,
  className,
}: AnimatedBeam02Props) {
  const rawId = React.useId();
  const safeId = React.useMemo(
    () => `al-edrisy-beam02-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`,
    [rawId]
  );

  const shouldReduceMotion = useReducedMotion();
  const [isInView, setIsInView] = React.useState(true);
  const [geometry, setGeometry] = React.useState<BeamGeometry>(EMPTY_GEOMETRY);

  const effectivePathOpacity = pathOpacity ?? (pathColor ? 0.2 : 1);
  const pulseCount = Math.round(clamp(pulses, 1, 12));
  const tailLength = clamp(tail, 0.05, 0.9);
  const glowStrength = clamp(glow, 0, 1);

  const resolvedDuration = React.useMemo(() => {
    if (typeof duration === "number" && Number.isFinite(duration) && duration > 0) {
      return Math.max(0.25, duration);
    }
    return mulberry32(seed)() * 3 + 4;
  }, [duration, seed]);

  const effectiveDelay = Math.max(0, Number.isFinite(delay) ? delay : 0);

  React.useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) {
          setIsInView(entry.isIntersecting);
        }
      },
      { threshold: 0.05 }
    );

    observer.observe(container);
    return () => {
      observer.disconnect();
    };
  }, [containerRef]);

  const updateGeometry = React.useCallback(() => {
    const container = containerRef.current;
    const fromEl = fromRef.current;
    const toEl = toRef.current;

    if (!container || !fromEl || !toEl) return;

    const containerRect = container.getBoundingClientRect();
    const rectA = fromEl.getBoundingClientRect();
    const rectB = toEl.getBoundingClientRect();

    const width = Math.max(1, Math.round(containerRect.width));
    const height = Math.max(1, Math.round(containerRect.height));

    const startX =
      rectA.left - containerRect.left + rectA.width / 2 + startXOffset;
    const startY =
      rectA.top - containerRect.top + rectA.height / 2 + startYOffset;
    const endX =
      rectB.left - containerRect.left + rectB.width / 2 + endXOffset;
    const endY =
      rectB.top - containerRect.top + rectB.height / 2 + endYOffset;

    if (Math.hypot(endX - startX, endY - startY) < 1) {
      setGeometry((prev) => (prev.pathD === "" ? prev : EMPTY_GEOMETRY));
      return;
    }

    const controlX = (startX + endX) / 2;
    const controlY = (startY + endY) / 2 - curvature;

    const pathD = `M ${startX.toFixed(1)},${startY.toFixed(1)} Q ${controlX.toFixed(1)},${controlY.toFixed(1)} ${endX.toFixed(1)},${endY.toFixed(1)}`;
    const travelPathD = reverse
      ? `M ${endX.toFixed(1)},${endY.toFixed(1)} Q ${controlX.toFixed(1)},${controlY.toFixed(1)} ${startX.toFixed(1)},${startY.toFixed(1)}`
      : pathD;

    const destX = reverse ? startX : endX;
    const destY = reverse ? startY : endY;

    setGeometry((prev) => {
      if (
        prev.pathD === pathD &&
        prev.travelPathD === travelPathD &&
        prev.destX === destX &&
        prev.destY === destY &&
        prev.width === width &&
        prev.height === height
      ) {
        return prev;
      }
      return { pathD, travelPathD, destX, destY, width, height };
    });
  }, [
    containerRef,
    fromRef,
    toRef,
    curvature,
    reverse,
    startXOffset,
    startYOffset,
    endXOffset,
    endYOffset,
  ]);

  React.useEffect(() => {
    updateGeometry();

    const rafId = window.requestAnimationFrame(updateGeometry);
    window.addEventListener("resize", updateGeometry);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        updateGeometry();
      });
      if (containerRef.current) observer.observe(containerRef.current);
      if (fromRef.current) observer.observe(fromRef.current);
      if (toRef.current) observer.observe(toRef.current);
    }

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", updateGeometry);
      observer?.disconnect();
    };
  }, [updateGeometry, containerRef, fromRef, toRef]);

  const shouldAnimate = !shouldReduceMotion && isInView && Boolean(geometry.travelPathD);
  const pulseIndices = React.useMemo(
    () => Array.from({ length: pulseCount }, (_, index) => index),
    [pulseCount]
  );

  const glowFilterId = `${safeId}-glow`;
  const bloomOuterId = `${safeId}-bloom-outer`;
  const bloomInnerId = `${safeId}-bloom-inner`;
  const packetHeadColor = `color-mix(in oklch, ${gradientStartColor} 35%, white)`;

  const coreTailLength = Math.max(0.03, tailLength * 0.65);
  const headLength = Math.max(0.02, Math.min(0.08, tailLength * 0.16));
  const bloomRadius = 26 + glowStrength * 22;

  return (
    <svg
      fill="none"
      width={geometry.width || "100%"}
      height={geometry.height || "100%"}
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute inset-0 h-full w-full transform-gpu overflow-visible",
        className
      )}
      viewBox={
        geometry.width > 0 && geometry.height > 0
          ? `0 0 ${geometry.width} ${geometry.height}`
          : undefined
      }
    >
      <defs>
        <filter
          id={glowFilterId}
          x="-40%"
          y="-40%"
          width="180%"
          height="180%"
          colorInterpolationFilters="sRGB"
        >
          <feGaussianBlur
            stdDeviation={1.4 + glowStrength * 2.8}
            result="blur"
          />
        </filter>

        <radialGradient id={bloomOuterId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={gradientStopColor} stopOpacity={0.75} />
          <stop offset="45%" stopColor={gradientStopColor} stopOpacity={0.28} />
          <stop offset="100%" stopColor={gradientStopColor} stopOpacity={0} />
        </radialGradient>

        <radialGradient id={bloomInnerId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={packetHeadColor} stopOpacity={0.95} />
          <stop offset="40%" stopColor={gradientStartColor} stopOpacity={0.55} />
          <stop offset="100%" stopColor={gradientStartColor} stopOpacity={0} />
        </radialGradient>
      </defs>

      {geometry.pathD ? (
        <g>
          {pathColor ? (
            <path
              d={geometry.pathD}
              stroke={pathColor}
              strokeWidth={pathWidth}
              strokeOpacity={effectivePathOpacity}
              strokeLinecap="round"
            />
          ) : (
            <g opacity={effectivePathOpacity}>
              {/* Outer glass cladding */}
              <path
                d={geometry.pathD}
                stroke="var(--border, currentColor)"
                strokeWidth={pathWidth + 2}
                strokeOpacity={0.55}
                strokeLinecap="round"
              />
              {/* Inner translucent optical core */}
              <path
                d={geometry.pathD}
                stroke="var(--muted-foreground, currentColor)"
                strokeWidth={pathWidth}
                strokeOpacity={0.26}
                strokeLinecap="round"
              />
              {/* Specular glass hairline */}
              <path
                d={geometry.pathD}
                stroke="var(--foreground, currentColor)"
                strokeWidth={Math.max(0.75, pathWidth * 0.4)}
                strokeOpacity={0.14}
                strokeLinecap="round"
              />
            </g>
          )}
        </g>
      ) : null}

      {shouldAnimate ? (
        <g>
          {pulseIndices.map((index) => {
            const staggerDelay =
              effectiveDelay + (index / pulseCount) * resolvedDuration;
            const commonTransition = {
              duration: resolvedDuration,
              delay: staggerDelay,
              ease: "linear" as const,
              repeat: Number.POSITIVE_INFINITY,
              repeatDelay: 0,
              times: [0, 0.06, 0.86, 1],
            };

            return (
              <React.Fragment key={index}>
                {/* Soft chromatic halo behind the dispersing tail */}
                {glowStrength > 0 ? (
                  <motion.path
                    d={geometry.travelPathD}
                    pathLength={1}
                    stroke={gradientStopColor}
                    strokeWidth={pathWidth * (2.2 + glowStrength * 2.2)}
                    strokeLinecap="round"
                    strokeDasharray={`${tailLength} 2`}
                    filter={`url(#${glowFilterId})`}
                    initial={{
                      strokeDashoffset: tailLength,
                      opacity: 0,
                    }}
                    animate={{
                      strokeDashoffset: [tailLength, -1],
                      opacity: [
                        0,
                        0.28 + glowStrength * 0.34,
                        0.24 + glowStrength * 0.3,
                        0,
                      ],
                    }}
                    transition={commonTransition}
                  />
                ) : null}

                {/* Trailing chromatic dispersion tail */}
                <motion.path
                  d={geometry.travelPathD}
                  pathLength={1}
                  stroke={gradientStopColor}
                  strokeWidth={pathWidth * 1.25}
                  strokeLinecap="round"
                  strokeDasharray={`${tailLength} 2`}
                  initial={{
                    strokeDashoffset: tailLength,
                    opacity: 0,
                  }}
                  animate={{
                    strokeDashoffset: [tailLength, -1],
                    opacity: [0, 0.55 + glowStrength * 0.2, 0.45 + glowStrength * 0.15, 0],
                  }}
                  transition={commonTransition}
                />

                {/* Primary chromatic mid-tail */}
                <motion.path
                  d={geometry.travelPathD}
                  pathLength={1}
                  stroke={gradientStartColor}
                  strokeWidth={pathWidth}
                  strokeLinecap="round"
                  strokeDasharray={`${coreTailLength} 2`}
                  initial={{
                    strokeDashoffset: coreTailLength,
                    opacity: 0,
                  }}
                  animate={{
                    strokeDashoffset: [coreTailLength, -1],
                    opacity: [0, 0.85, 0.85, 0],
                  }}
                  transition={commonTransition}
                />

                {/* Bright photon packet head */}
                <motion.path
                  d={geometry.travelPathD}
                  pathLength={1}
                  stroke={packetHeadColor}
                  strokeWidth={Math.max(1.5, pathWidth * 0.9)}
                  strokeLinecap="round"
                  strokeDasharray={`${headLength} 2`}
                  initial={{
                    strokeDashoffset: headLength,
                    opacity: 0,
                  }}
                  animate={{
                    strokeDashoffset: [headLength, -1],
                    opacity: [0, 0.98, 0.98, 0],
                  }}
                  transition={commonTransition}
                />

                {/* Arrival bloom behind destination node */}
                {glowStrength > 0 ? (
                  <g>
                    <motion.circle
                      cx={geometry.destX}
                      cy={geometry.destY}
                      r={bloomRadius}
                      fill={`url(#${bloomOuterId})`}
                      style={{
                        transformBox: "fill-box",
                        transformOrigin: "center",
                      }}
                      initial={{ scale: 0.4, opacity: 0 }}
                      animate={{
                        scale: [0.4, 0.4, 1.05 + glowStrength * 0.35, 1.35 + glowStrength * 0.4],
                        opacity: [0, 0, 0.35 + glowStrength * 0.45, 0],
                      }}
                      transition={{
                        duration: resolvedDuration,
                        delay: staggerDelay,
                        ease: [0.23, 1, 0.32, 1],
                        repeat: Number.POSITIVE_INFINITY,
                        repeatDelay: 0,
                        times: [0, 0.72, 0.88, 1],
                      }}
                    />
                    <motion.circle
                      cx={geometry.destX}
                      cy={geometry.destY}
                      r={bloomRadius * 0.52}
                      fill={`url(#${bloomInnerId})`}
                      style={{
                        transformBox: "fill-box",
                        transformOrigin: "center",
                      }}
                      initial={{ scale: 0.35, opacity: 0 }}
                      animate={{
                        scale: [0.35, 0.35, 1 + glowStrength * 0.25, 1.2 + glowStrength * 0.3],
                        opacity: [0, 0, 0.45 + glowStrength * 0.45, 0],
                      }}
                      transition={{
                        duration: resolvedDuration,
                        delay: staggerDelay,
                        ease: [0.23, 1, 0.32, 1],
                        repeat: Number.POSITIVE_INFINITY,
                        repeatDelay: 0,
                        times: [0, 0.74, 0.89, 1],
                      }}
                    />
                  </g>
                ) : null}
              </React.Fragment>
            );
          })}
        </g>
      ) : null}
    </svg>
  );
}

export default AnimatedBeam02;
