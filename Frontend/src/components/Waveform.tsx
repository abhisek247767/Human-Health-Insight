import { useEffect, useRef, type RefObject } from "react";
import type { TraceBuffer } from "../vitals/traceBuffer";

type Traces = { breath: TraceBuffer; pulse: TraceBuffer };

type Props = {
  traces: RefObject<Traces>;
  kind: keyof Traces;
  label: string;
  /** Line colour (hex), bright enough for the dark monitor background. */
  color: string;
  /** Seconds of signal shown across the width. */
  windowSeconds?: number;
  /** Seconds between moving vertical grid lines. */
  gridSeconds?: number;
  height?: number;
  /** true = scroll in real time; false = freeze on the last samples received. */
  live: boolean;
  /** Current reading shown in the header, e.g. "72". */
  value?: number | null;
  unit?: string;
  stable?: boolean;
};

const TIME_AXIS = 18; // px reserved at the bottom for time labels

/** Monitor-style scrolling waveform of a SmartSpectra signal, drawn on a canvas every frame. */
export function Waveform({
  traces,
  kind,
  label,
  color,
  windowSeconds = 12,
  gridSeconds = 1,
  height = 132,
  live,
  value,
  unit,
  stable,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const props = useRef({ live, color, windowSeconds, gridSeconds });
  useEffect(() => {
    props.current = { live, color, windowSeconds, gridSeconds };
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    let width = 0;
    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      width = canvas.clientWidth;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    // Smoothed vertical scale, so the line doesn't jump when a peak scrolls out of view
    let scaleMin: number | null = null;
    let scaleMax: number | null = null;
    let raf = 0;

    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      const p = props.current;
      const buf = traces.current[kind];
      const windowMs = p.windowSeconds * 1000;
      const edge = p.live ? buf.displayEdge(now) : (buf.lastTime ?? now);
      const from = edge - windowMs;
      const plotH = height - TIME_AXIS;
      const pad = 12;
      const x = (t: number) => ((t - from) / windowMs) * width;

      ctx.clearRect(0, 0, width, height);

      // Grid: fixed horizontal lines, vertical lines that scroll with the signal
      ctx.lineWidth = 1;
      ctx.strokeStyle = "rgba(148,163,184,0.10)";
      ctx.beginPath();
      for (let i = 1; i < 4; i++) {
        const gy = Math.round((plotH / 4) * i) + 0.5;
        ctx.moveTo(0, gy);
        ctx.lineTo(width, gy);
      }
      const gridMs = p.gridSeconds * 1000;
      for (let gt = Math.ceil(from / gridMs) * gridMs; gt <= edge; gt += gridMs) {
        const gx = Math.round(x(gt)) + 0.5;
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, plotH);
      }
      ctx.stroke();

      // Time axis labels (fixed positions)
      ctx.fillStyle = "rgba(148,163,184,0.75)";
      ctx.font = "11px system-ui, sans-serif";
      ctx.textBaseline = "bottom";
      const step = p.windowSeconds >= 15 ? 5 : p.windowSeconds >= 6 ? 2 : 1;
      for (let s = step; s < p.windowSeconds; s += step) {
        const lx = width - (s / p.windowSeconds) * width;
        ctx.textAlign = "center";
        ctx.fillText(`-${s}s`, lx, height - 2);
      }
      ctx.textAlign = "right";
      ctx.fillText(p.live ? "now" : "end", width - 4, height - 2);

      const samples = buf.range(from - 500, edge);
      if (samples.length < 2) {
        ctx.fillStyle = "rgba(203,213,225,0.7)";
        ctx.font = "13px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(p.live ? "Waiting for signal…" : "No signal recorded", width / 2, plotH / 2);
        // Flat baseline, like a monitor with no input
        ctx.strokeStyle = `${p.color}55`;
        ctx.setLineDash([4, 6]);
        ctx.beginPath();
        ctx.moveTo(0, plotH / 2 + 18);
        ctx.lineTo(width, plotH / 2 + 18);
        ctx.stroke();
        ctx.setLineDash([]);
        return;
      }

      let min = Infinity;
      let max = -Infinity;
      for (const s of samples) {
        if (s.v < min) min = s.v;
        if (s.v > max) max = s.v;
      }
      // Expand at once for a new peak, shrink back slowly (instantly when frozen)
      const k = p.live ? 0.03 : 1;
      scaleMin = scaleMin == null || min < scaleMin ? min : scaleMin + (min - scaleMin) * k;
      scaleMax = scaleMax == null || max > scaleMax ? max : scaleMax + (max - scaleMax) * k;
      const lo = scaleMin;
      const span = scaleMax - lo || 1;
      const y = (v: number) => pad + (1 - (v - lo) / span) * (plotH - pad * 2);

      // Smooth curve through the samples (midpoint quadratic curves)
      const pts = samples.map((s) => [x(s.t), y(s.v)] as const);
      const trace = () => {
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length - 1; i++) {
          const mx = (pts[i][0] + pts[i + 1][0]) / 2;
          const my = (pts[i][1] + pts[i + 1][1]) / 2;
          ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
        }
        const last = pts[pts.length - 1];
        ctx.lineTo(last[0], last[1]);
      };

      // Fill under the curve
      const fill = ctx.createLinearGradient(0, 0, 0, plotH);
      fill.addColorStop(0, `${p.color}40`);
      fill.addColorStop(1, `${p.color}00`);
      ctx.beginPath();
      trace();
      ctx.lineTo(pts[pts.length - 1][0], plotH);
      ctx.lineTo(pts[0][0], plotH);
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();

      // Glowing line, fading in from the left
      const stroke = ctx.createLinearGradient(0, 0, width, 0);
      stroke.addColorStop(0, `${p.color}30`);
      stroke.addColorStop(0.25, p.color);
      stroke.addColorStop(1, p.color);
      ctx.save();
      ctx.shadowColor = p.color;
      ctx.shadowBlur = 10;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 2.2;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.beginPath();
      trace();
      ctx.stroke();
      ctx.restore();

      // Leading dot with a soft pulsing halo
      if (p.live) {
        const [lx, ly] = pts[pts.length - 1];
        const dx = Math.min(lx, width - 6);
        const halo = 6 + 3 * Math.sin(now / 180);
        ctx.fillStyle = `${p.color}40`;
        ctx.beginPath();
        ctx.arc(dx, ly, halo, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#fff";
        ctx.beginPath();
        ctx.arc(dx, ly, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    };
    raf = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [traces, kind, height]);

  return (
    <figure className="hi-wave">
      <figcaption className="hi-wave-head">
        <span className="hi-wave-label">
          <span className="hi-wave-swatch" style={{ background: color, boxShadow: `0 0 8px ${color}` }} />
          {label}
          {live && <span className="hi-wave-live">LIVE</span>}
        </span>
        <span className="hi-wave-value" style={{ color }}>
          {value != null ? Math.round(value) : "--"}
          {unit && <small>{unit}</small>}
          {value != null && stable !== undefined && (
            <span className={`hi-wave-state ${stable ? "ok" : "warn"}`}>{stable ? "stable" : "settling"}</span>
          )}
        </span>
      </figcaption>
      <canvas
        ref={canvasRef}
        className="hi-wave-canvas"
        style={{ height }}
        role="img"
        aria-label={`${label} waveform from the camera${value != null ? `, currently ${Math.round(value)} ${unit ?? ""}` : ""}`}
      />
    </figure>
  );
}
