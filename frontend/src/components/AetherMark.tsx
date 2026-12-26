// The Aether Link symbol: an "A" with a branching link inside it.
// Dark and light versions use the team's two logo files' colors and switch
// with the theme. It draws itself in once, reacts on hover, and can wear a
// little cap of snow with flakes falling around it while snow is on.

// Colors come from CSS (dark: #0B0F17 / #60A5FA / #38BDF8, light: #F6F7F9 /
// #1D4ED8 / #0EA5E9), so they follow the theme and fade when it changes.

interface AetherMarkProps {
  size?: number;
  /** Show the snow cap and falling flakes around the symbol. */
  snowing?: boolean;
  /** Draw the symbol in when it first appears (on by default). */
  animate?: boolean;
  className?: string;
  title?: string;
}

const FLAKES = [
  { left: '-18%', delay: '0s', duration: '3.4s', size: 3 },
  { left: '12%', delay: '1.1s', duration: '2.9s', size: 2 },
  { left: '38%', delay: '2.2s', duration: '3.8s', size: 2.5 },
  { left: '64%', delay: '0.6s', duration: '3.1s', size: 2 },
  { left: '92%', delay: '1.7s', duration: '3.6s', size: 3 },
  { left: '118%', delay: '2.8s', duration: '3.2s', size: 2 },
];

export default function AetherMark({ size = 30, snowing = false, animate = true, className = '', title }: AetherMarkProps) {
  return (
    <span
      className={`aether-mark${animate ? ' aether-mark--intro' : ''}${snowing ? ' is-snowing' : ''}${className ? ` ${className}` : ''}`}
      style={{ width: size, height: size }}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      <svg viewBox="0 0 512 512" width={size} height={size} className="aether-mark__svg" focusable="false">
        <rect className="aether-mark__tile" width="512" height="512" rx="112" />
        <g transform="translate(76 76)">
          <path
            className="aether-mark__outline"
            pathLength={1}
            d="M180 24 L42 292 Q36 306 52 306 H106 L180 161 L254 306 H308 Q324 306 318 292 L180 24Z"
            fill="none"
            strokeWidth="24"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            className="aether-mark__branch"
            pathLength={1}
            d="M180 161 V274 M180 210 L112 244 M180 210 L248 244"
            fill="none"
            strokeWidth="18"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle className="aether-mark__node aether-mark__node--apex" cx="180" cy="145" r="20" strokeWidth="14" />
          <circle className="aether-mark__node aether-mark__node--1" cx="112" cy="244" r="15" />
          <circle className="aether-mark__node aether-mark__node--2" cx="248" cy="244" r="15" />
          <circle className="aether-mark__node aether-mark__node--3" cx="180" cy="274" r="15" />
        </g>
      </svg>

      {snowing && (
        <>
          {/* A soft cap of snow resting on the tile. */}
          <svg className="aether-mark__cap" viewBox="0 0 64 14" preserveAspectRatio="none" aria-hidden="true">
            <path d="M3 13 C2 7 6 5.5 10 6.4 C12.5 3.6 16.5 4.2 19 5.8 C22 2.6 27 3 30 5.2 C33.5 2.2 39 2.8 41.5 5.4 C44.5 3.2 49.5 3.6 52 6.2 C56.5 4.8 61.5 6.6 61 13 Z" />
          </svg>
          <span className="aether-mark__flakes" aria-hidden="true">
            {FLAKES.map((f, i) => (
              <span
                key={i}
                className="aether-mark__flake"
                style={{
                  left: f.left,
                  width: f.size,
                  height: f.size,
                  animationDelay: f.delay,
                  animationDuration: f.duration,
                }}
              />
            ))}
          </span>
        </>
      )}
    </span>
  );
}
