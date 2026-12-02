import { useEffect, useId, useMemo, useRef } from "react";

export type SonarTargetState = "ok" | "warn" | "err";

export interface SonarRadarTarget {
  id: string;
  agent: string;
  short: string;
  state: SonarTargetState;
  status: string;
  version: string;
  source: string;
  angle: number;
  dist: number;
}

interface Props {
  targets: SonarRadarTarget[];
  selectedIndex: number;
  onSelect: (index: number) => void;
  fastSweep?: boolean;
  ariaLabel: string;
}

const CX = 110;
const CY = 110;
const SCREEN_R = 78;
const SWEEP_SPAN = 64;
const SWEEP_STEPS = 14;

function polar(cx: number, cy: number, r: number, deg: number) {
  const rad = ((deg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function targetColor(state: SonarTargetState): string {
  if (state === "err") return "#f87171";
  if (state === "warn") return "#fbbf24";
  return "#2dd4bf";
}

function buildStaticSweepSegments() {
  const segments: Array<{ d: string; opacity: number }> = [];
  for (let i = 0; i < SWEEP_STEPS; i += 1) {
    const a1 = -(i + 1) * (SWEEP_SPAN / SWEEP_STEPS);
    const a2 = -i * (SWEEP_SPAN / SWEEP_STEPS);
    const p1 = polar(CX, CY, SCREEN_R, a1);
    const p2 = polar(CX, CY, SCREEN_R, a2);
    const opacity = Math.pow(1 - i / SWEEP_STEPS, 2.2) * 0.34;
    segments.push({
      d: `M ${CX} ${CY} L ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} A ${SCREEN_R} ${SCREEN_R} 0 0 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)} Z`,
      opacity,
    });
  }
  return segments;
}

function buildTicks() {
  const ticks: Array<{ x1: number; y1: number; x2: number; y2: number; major: boolean }> = [];
  for (let d = 0; d < 360; d += 5) {
    const major = d % 30 === 0;
    const mid = d % 15 === 0 && !major;
    const r1 = 95;
    const r2 = major ? r1 - 7.5 : mid ? r1 - 5 : r1 - 3;
    const p1 = polar(CX, CY, r1, d);
    const p2 = polar(CX, CY, r2, d);
    ticks.push({ x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, major });
  }
  return ticks;
}

const SWEEP_SEGMENTS = buildStaticSweepSegments();
const BEZEL_TICKS = buildTicks();
const SCREW_ANGLES = [45, 135, 225, 315] as const;

export function SonarCompassRadar({
  targets,
  selectedIndex,
  onSelect,
  fastSweep = false,
  ariaLabel,
}: Props) {
  const uid = useId().replace(/:/g, "");
  const sweepGroupRef = useRef<SVGGElement>(null);
  const haloRefs = useRef<Array<SVGCircleElement | null>>([]);
  const angleRef = useRef(40);
  const fastSweepRef = useRef(fastSweep);
  fastSweepRef.current = fastSweep;

  const points = useMemo(
    () =>
      targets.map((target, index) => {
        const pos = polar(CX, CY, target.dist * (SCREEN_R - 10), target.angle);
        return {
          ...target,
          index,
          x: pos.x,
          y: pos.y,
          color: targetColor(target.state),
        };
      }),
    [targets],
  );

  const pointsRef = useRef(points);
  pointsRef.current = points;
  const selectedRef = useRef(selectedIndex);
  selectedRef.current = selectedIndex;

  useEffect(() => {
    const reduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      sweepGroupRef.current?.setAttribute("transform", `rotate(${angleRef.current} ${CX} ${CY})`);
      return;
    }

    let rafId = 0;
    let lastTs = performance.now();

    const frame = (now: number) => {
      const dt = Math.min(50, Math.max(0, now - lastTs)) / 1000;
      lastTs = now;
      const speed = fastSweepRef.current ? 320 : 58;
      angleRef.current = (angleRef.current + speed * dt) % 360;

      const sweep = angleRef.current;
      sweepGroupRef.current?.setAttribute(
        "transform",
        `rotate(${sweep.toFixed(2)} ${CX} ${CY})`,
      );

      const currentPoints = pointsRef.current;
      const activeIdx = selectedRef.current;
      for (let i = 0; i < currentPoints.length; i += 1) {
        const halo = haloRefs.current[i];
        if (!halo) continue;
        const delta = (((sweep - currentPoints[i].angle) % 360) + 360) % 360;
        const flash = delta < 58 ? Math.pow(1 - delta / 58, 1.8) : 0;
        const isSelected = i === activeIdx;
        const haloR = 5.5 + flash * 5.5 + (isSelected ? 2.4 : 0);
        const opacity = Math.min(0.95, 0.24 + flash * 0.72 + (isSelected ? 0.3 : 0)) * 0.34;
        halo.setAttribute("r", haloR.toFixed(2));
        halo.setAttribute("fill-opacity", opacity.toFixed(3));
      }

      rafId = window.requestAnimationFrame(frame);
    };

    rafId = window.requestAnimationFrame(frame);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  const selected = points[selectedIndex] ?? points[0] ?? null;

  return (
    <div className="agent-sonar-radar-slot">
      <svg
        className="agent-sonar-radar-svg"
        viewBox="0 0 220 220"
        role="img"
        aria-label={ariaLabel}
      >
        <defs>
          <linearGradient id={`sonar-bezel-${uid}`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#37434a" />
            <stop offset="32%" stopColor="#1a2126" />
            <stop offset="68%" stopColor="#28333a" />
            <stop offset="100%" stopColor="#11161a" />
          </linearGradient>
          <radialGradient id={`sonar-screen-${uid}`} cx="50%" cy="46%" r="55%">
            <stop offset="0%" stopColor="#0e2c30" />
            <stop offset="68%" stopColor="#07191d" />
            <stop offset="100%" stopColor="#040d10" />
          </radialGradient>
          <clipPath id={`sonar-clip-${uid}`}>
            <circle cx={CX} cy={CY} r={SCREEN_R} />
          </clipPath>
          <filter id={`sonar-glow-${uid}`} x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="2.1" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
          <linearGradient id={`sonar-glass-${uid}`} x1="0" y1="0" x2="0.6" y2="0.9">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0.16" />
            <stop offset="38%" stopColor="#ffffff" stopOpacity="0.03" />
            <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
          </linearGradient>
        </defs>

        {/* 双层倒角深空钛金属表圈 */}
        <circle
          cx={CX}
          cy={CY}
          r="107"
          fill={`url(#sonar-bezel-${uid})`}
          stroke="rgba(255,255,255,0.13)"
          strokeWidth="1"
        />
        <circle
          cx={CX}
          cy={CY}
          r="97.5"
          fill="rgba(5,10,12,0.78)"
          stroke="rgba(45,212,191,0.26)"
          strokeWidth="0.9"
        />

        {/* 四角微缩沉头螺丝 */}
        {SCREW_ANGLES.map((deg) => {
          const p = polar(CX, CY, 102.5, deg);
          return (
            <g key={deg} transform={`translate(${p.x.toFixed(1)},${p.y.toFixed(1)}) rotate(${deg + 25})`}>
              <circle r="2.7" fill="#273238" stroke="rgba(255,255,255,0.22)" strokeWidth="0.6" />
              <line x1="-1.6" y1="0" x2="1.6" y2="0" stroke="rgba(0,0,0,0.7)" strokeWidth="0.8" />
            </g>
          );
        })}

        {/* 72 格精密外圈刻度齿 */}
        {BEZEL_TICKS.map((tick, idx) => (
          <line
            key={idx}
            x1={tick.x1.toFixed(1)}
            y1={tick.y1.toFixed(1)}
            x2={tick.x2.toFixed(1)}
            y2={tick.y2.toFixed(1)}
            stroke={tick.major ? "rgba(186,230,225,0.76)" : "rgba(148,184,180,0.28)"}
            strokeWidth={tick.major ? 1.3 : 0.75}
          />
        ))}

        {/* N/E/S/W 方位铭标 */}
        <text x="110" y="23" textAnchor="middle" fill="#5eead4" fontSize="7.5" fontFamily="ui-monospace,monospace" fontWeight="700">N</text>
        <text x="198" y="112.5" textAnchor="middle" fill="rgba(210,235,232,0.56)" fontSize="7" fontFamily="ui-monospace,monospace">E</text>
        <text x="110" y="201" textAnchor="middle" fill="rgba(210,235,232,0.56)" fontSize="7" fontFamily="ui-monospace,monospace">S</text>
        <text x="22" y="112.5" textAnchor="middle" fill="rgba(210,235,232,0.56)" fontSize="7" fontFamily="ui-monospace,monospace">W</text>

        {/* 深海声呐屏幕底盘 */}
        <circle
          cx={CX}
          cy={CY}
          r={SCREEN_R}
          fill={`url(#sonar-screen-${uid})`}
          stroke="#2dd4bf"
          strokeOpacity="0.45"
          strokeWidth="1.2"
        />

        <g clipPath={`url(#sonar-clip-${uid})`}>
          {/* 同心距标环与纤细十字准星 */}
          <circle cx={CX} cy={CY} r={(SCREEN_R * 0.34).toFixed(1)} fill="none" stroke="#2dd4bf" strokeOpacity="0.2" strokeWidth="0.85" />
          <circle cx={CX} cy={CY} r={(SCREEN_R * 0.67).toFixed(1)} fill="none" stroke="#2dd4bf" strokeOpacity="0.22" strokeWidth="0.85" strokeDasharray="3 3" />
          <line x1={CX} y1={CY - SCREEN_R} x2={CX} y2={CY + SCREEN_R} stroke="#2dd4bf" strokeOpacity="0.16" strokeWidth="0.8" />
          <line x1={CX - SCREEN_R} y1={CY} x2={CX + SCREEN_R} y2={CY} stroke="#2dd4bf" strokeOpacity="0.16" strokeWidth="0.8" />
          <line x1={CX - 56} y1={CY - 56} x2={CX + 56} y2={CY + 56} stroke="#2dd4bf" strokeOpacity="0.09" strokeWidth="0.7" />
          <line x1={CX + 56} y1={CY - 56} x2={CX - 56} y2={CY + 56} stroke="#2dd4bf" strokeOpacity="0.09" strokeWidth="0.7" />

          {/* 旋转激光扫描前沿 + 64° 余晖扇面 */}
          <g ref={sweepGroupRef} transform={`rotate(40 ${CX} ${CY})`}>
            {SWEEP_SEGMENTS.map((seg, i) => (
              <path key={i} d={seg.d} fill="#2dd4bf" fillOpacity={seg.opacity.toFixed(3)} />
            ))}
            <line
              x1={CX}
              y1={CY}
              x2={CX}
              y2={CY - SCREEN_R}
              stroke="#5eead4"
              strokeWidth="1.6"
              strokeLinecap="round"
              filter={`url(#sonar-glow-${uid})`}
            />
          </g>

          {/* 选中目标的精密四角锁定框 + 中心方位虚线 + 涟漪 */}
          {selected && (
            <g>
              <line
                x1={CX}
                y1={CY}
                x2={selected.x.toFixed(1)}
                y2={selected.y.toFixed(1)}
                stroke={selected.color}
                strokeWidth="0.9"
                strokeDasharray="2.5 2.5"
                strokeOpacity="0.55"
              />
              <g stroke={selected.color} strokeWidth="1.35" fill="none" strokeLinecap="round">
                <path d={`M ${(selected.x - 9.5).toFixed(1)} ${(selected.y - 4.5).toFixed(1)} V ${(selected.y - 9.5).toFixed(1)} H ${(selected.x - 4.5).toFixed(1)}`} />
                <path d={`M ${(selected.x + 4.5).toFixed(1)} ${(selected.y - 9.5).toFixed(1)} H ${(selected.x + 9.5).toFixed(1)} V ${(selected.y - 4.5).toFixed(1)}`} />
                <path d={`M ${(selected.x - 9.5).toFixed(1)} ${(selected.y + 4.5).toFixed(1)} V ${(selected.y + 9.5).toFixed(1)} H ${(selected.x - 4.5).toFixed(1)}`} />
                <path d={`M ${(selected.x + 4.5).toFixed(1)} ${(selected.y + 9.5).toFixed(1)} H ${(selected.x + 9.5).toFixed(1)} V ${(selected.y + 4.5).toFixed(1)}`} />
              </g>
              <circle
                cx={selected.x.toFixed(1)}
                cy={selected.y.toFixed(1)}
                r="4"
                fill="none"
                stroke={selected.color}
                className="agent-sonar-ping-wave"
              />
            </g>
          )}

          {/* CLI 回波光点 */}
          {points.map((pt) => {
            const isSel = pt.index === selectedIndex;
            const labelY = pt.y > 155 ? pt.y - 10 : pt.y + 13;
            return (
              <g
                key={pt.id}
                className="agent-sonar-blip"
                role="button"
                tabIndex={0}
                aria-label={`${pt.agent} · ${pt.status} · ${pt.version}`}
                aria-pressed={isSel}
                onClick={() => onSelect(pt.index)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onSelect(pt.index);
                  }
                }}
              >
                <title>{`${pt.agent} · ${pt.status} · ${pt.version}`}</title>
                <circle cx={pt.x.toFixed(1)} cy={pt.y.toFixed(1)} r="12" fill="transparent" />
                <circle
                  ref={(node) => {
                    haloRefs.current[pt.index] = node;
                  }}
                  cx={pt.x.toFixed(1)}
                  cy={pt.y.toFixed(1)}
                  r={isSel ? "8" : "5.5"}
                  fill={pt.color}
                  fillOpacity={isSel ? "0.2" : "0.1"}
                />
                <circle
                  className="agent-sonar-blip-core"
                  cx={pt.x.toFixed(1)}
                  cy={pt.y.toFixed(1)}
                  r={isSel ? 4.3 : 3.4}
                  fill={pt.color}
                  stroke="#061214"
                  strokeWidth="1"
                />
                <text
                  x={pt.x.toFixed(1)}
                  y={labelY.toFixed(1)}
                  textAnchor="middle"
                  fill={isSel ? "#ffffff" : "rgba(220,245,240,0.68)"}
                  fontSize={isSel ? 7.8 : 6.7}
                  fontFamily="ui-monospace,monospace"
                  fontWeight={isSel ? 700 : 500}
                >
                  {pt.short}
                </text>
              </g>
            );
          })}

          {/* 中心发射晶体核 */}
          <circle cx={CX} cy={CY} r="5" fill="#2dd4bf" fillOpacity="0.22" />
          <circle cx={CX} cy={CY} r="2.2" fill="#5eead4" />

          {/* 蓝宝石弧面玻璃反光镀膜 */}
          <path
            d={`M ${CX - SCREEN_R} ${CY - 8} A ${SCREEN_R} ${SCREEN_R} 0 0 1 ${CX + SCREEN_R * 0.72} ${CY - SCREEN_R * 0.68} Q ${CX - 10} ${CY - 22} ${CX - SCREEN_R} ${CY - 8} Z`}
            fill={`url(#sonar-glass-${uid})`}
            pointerEvents="none"
          />
        </g>
      </svg>
    </div>
  );
}
