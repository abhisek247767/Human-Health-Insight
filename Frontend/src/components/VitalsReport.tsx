import type { ReactNode } from "react";
import type { Reading } from "../vitals/useVitalsSession";
import type { Sample } from "../vitals/traceBuffer";
import { BreathIcon, CheckIcon, HeartIcon, SparkleIcon } from "./HealthIcons";

/*
 * Report shown after a measurement, printable / savable as PDF.
 * Built only in the browser from this session's readings. It is never sent to or stored on the server,
 * and it deliberately contains no name, email or account details.
 */

export type ReportPoint = { t: number; hr: number | null; hrStable: boolean; br: number | null; brStable: boolean };

export type ReportData = {
  startedAt: Date;
  durationS: number;
  heartRate: Reading;
  breathingRate: Reading;
  points: ReportPoint[];
  breathWave: Sample[];
  pulseWave: Sample[];
};

export type ReportInsight = {
  urgency: "none" | "checkup" | "urgent";
  summary: string;
  tips: string[];
  source: "ai" | "rules";
  disclaimer: string;
};

// Typical adult resting ranges (same "normal" bands the backend rules use)
const HR_RANGE: [number, number] = [60, 100];
const BR_RANGE: [number, number] = [12, 20];

const URGENCY_NOTICE: Record<ReportInsight["urgency"], string> = {
  none: "Your readings look within the typical resting range.",
  checkup: "Some readings are outside the typical range. Consider a routine doctor check-up if they stay like this.",
  urgent:
    "A reading is far outside the typical range. If you have chest pain, dizziness, fainting or trouble breathing, seek medical care now.",
};

type Props = {
  report: ReportData;
  insight: ReportInsight | null;
  tipsAction?: ReactNode;
};

export function VitalsReport({ report, insight, tipsAction }: Props) {
  const hrSeries = report.points.filter((p) => p.hr != null).map((p) => ({ t: p.t, v: p.hr!, stable: p.hrStable }));
  const brSeries = report.points.filter((p) => p.br != null).map((p) => ({ t: p.t, v: p.br!, stable: p.brStable }));

  function downloadPdf() {
    // The browser's print dialog renders the report as a vector PDF ("Save as PDF").
    const title = document.title;
    document.title = `Vitals-Report-${fileStamp(report.startedAt)}`;
    const restore = () => {
      document.title = title;
      window.removeEventListener("afterprint", restore);
    };
    window.addEventListener("afterprint", restore);
    window.print();
  }

  return (
    <section className="hi-card hi-report" aria-labelledby="hi-report-title">
      <header className="hi-report-head">
        <div>
          <p className="hi-report-brand">Human Health Insight</p>
          <h2 id="hi-report-title" className="hi-report-title">
            Vitals report
          </h2>
          <p className="hi-report-meta">
            {report.startedAt.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} · {report.durationS}{" "}
            s camera measurement
          </p>
        </div>
        <div className="hi-report-actions hi-no-print">
          <button className="hi-btn hi-btn-primary" onClick={downloadPdf}>
            Download PDF
          </button>
          <span className="hi-hint">Choose “Save as PDF” in the dialog</span>
        </div>
      </header>

      {/* Summary */}
      <div className="hi-report-summary">
        <SummaryTile
          kind="heart"
          icon={<HeartIcon size={22} />}
          label="Heart rate"
          reading={report.heartRate}
          unit="bpm"
          range={HR_RANGE}
          series={hrSeries}
        />
        <SummaryTile
          kind="breath"
          icon={<BreathIcon size={22} />}
          label="Breathing rate"
          reading={report.breathingRate}
          unit="breaths/min"
          range={BR_RANGE}
          series={brSeries}
        />
      </div>

      {/* Trends */}
      <div className="hi-report-grid">
        <ChartBlock title="Heart rate during the measurement">
          <TrendChart series={hrSeries} color="#e11d48" unit="bpm" range={HR_RANGE} duration={report.durationS} />
        </ChartBlock>
        <ChartBlock title="Breathing rate during the measurement">
          <TrendChart series={brSeries} color="#0284c7" unit="/min" range={BR_RANGE} duration={report.durationS} />
        </ChartBlock>
      </div>
      <p className="hi-report-legend">
        <span className="lg-solid" /> stable reading <span className="lg-dash" /> still settling{" "}
        <span className="lg-band" /> typical resting range
      </p>

      {/* Waveform snapshots */}
      <div className="hi-report-grid">
        <ChartBlock title={`Breathing waveform (last ${spanSeconds(report.breathWave)} s)`}>
          <WaveSnapshot samples={report.breathWave} color="#0284c7" />
        </ChartBlock>
        <ChartBlock title={`Pulse waveform (last ${spanSeconds(report.pulseWave)} s)`}>
          <WaveSnapshot samples={report.pulseWave} color="#e11d48" />
        </ChartBlock>
      </div>

      {/* Tips */}
      <div className="hi-report-section">
        <h3>
          <SparkleIcon size={18} /> Health tips
        </h3>
        {insight ? (
          <>
            <p className={`hi-notice ${insight.urgency}`}>{URGENCY_NOTICE[insight.urgency]}</p>
            <p style={{ margin: 0 }}>{insight.summary}</p>
            <ul className="hi-tips">
              {insight.tips.map((tip) => (
                <li key={tip}>
                  <CheckIcon size={18} />
                  <span>{tip}</span>
                </li>
              ))}
            </ul>
            <p className="hi-disclaimer">
              {insight.source === "ai" ? "Tips written by AI from your stable readings." : "Built-in tips (AI unavailable)."}
            </p>
          </>
        ) : (
          <div className="hi-report-tips-empty">
            <p className="hi-hint" style={{ margin: 0 }}>
              No tips added to this report yet.
            </p>
            <span className="hi-no-print">{tipsAction}</span>
          </div>
        )}
      </div>

      <footer className="hi-report-foot">
        <p>
          <strong>Not a medical diagnosis.</strong> Camera-based readings are wellness information and can be
          inaccurate. If you feel unwell, contact a doctor.
        </p>
        <p>
          Generated in your browser. The video and this report are not stored on our servers, and the report contains
          no personal details.
        </p>
      </footer>
    </section>
  );
}

type Point = { t: number; v: number; stable: boolean };

function SummaryTile(p: {
  kind: "heart" | "breath";
  icon: ReactNode;
  label: string;
  reading: Reading;
  unit: string;
  range: [number, number];
  series: Point[];
}) {
  const v = p.reading.value;
  const stablePct = p.series.length
    ? Math.round((p.series.filter((s) => s.stable).length / p.series.length) * 100)
    : null;
  const values = p.series.map((s) => s.v);
  const position = v == null ? null : v < p.range[0] ? "below" : v > p.range[1] ? "above" : "within";
  return (
    <div className={`hi-report-tile ${p.kind}`}>
      <div className="hi-report-tile-head">
        <span className="hi-report-tile-icon">{p.icon}</span>
        {p.label}
      </div>
      <div className="hi-report-tile-value">
        {v != null ? Math.round(v) : "—"}
        <span className="hi-unit">{p.unit}</span>
      </div>
      <div className="hi-report-chips">
        {v != null && (
          <span className={`hi-badge ${p.reading.stable ? "ok" : "warn"}`}>
            {p.reading.stable ? "Stable" : "Did not stabilize"}
          </span>
        )}
        {position && (
          <span className={`hi-badge ${position === "within" ? "ok" : "warn"}`}>
            {position === "within" ? "Within" : position === "below" ? "Below" : "Above"} typical range
          </span>
        )}
      </div>
      <dl className="hi-report-facts">
        <dt>Typical resting</dt>
        <dd>
          {p.range[0]}–{p.range[1]} {p.unit}
        </dd>
        <dt>Range seen</dt>
        <dd>{values.length ? `${Math.round(Math.min(...values))}–${Math.round(Math.max(...values))} ${p.unit}` : "—"}</dd>
        <dt>Time stable</dt>
        <dd>{stablePct != null ? `${stablePct}%` : "—"}</dd>
      </dl>
    </div>
  );
}

function ChartBlock({ title, children }: { title: string; children: ReactNode }) {
  return (
    <figure className="hi-report-chart">
      <figcaption>{title}</figcaption>
      {children}
    </figure>
  );
}

const W = 560;
const H = 190;
const PAD = { l: 38, r: 14, t: 12, b: 26 };

/** Reading over time: solid where stable, dashed while settling, shaded typical range. */
function TrendChart({
  series,
  color,
  unit,
  range,
  duration,
}: {
  series: Point[];
  color: string;
  unit: string;
  range: [number, number];
  duration: number;
}) {
  if (series.length < 2) return <p className="hi-report-empty">Not enough readings to draw a trend.</p>;

  const vals = series.map((s) => s.v);
  const lo = Math.floor((Math.min(...vals, range[0]) - 4) / 5) * 5;
  const hi = Math.ceil((Math.max(...vals, range[1]) + 4) / 5) * 5;
  const maxT = Math.max(duration, series[series.length - 1].t, 1);
  const x = (t: number) => PAD.l + (t / maxT) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - (v - lo) / (hi - lo)) * (H - PAD.t - PAD.b);

  const yStep = niceStep((hi - lo) / 4);
  const yTicks: number[] = [];
  for (let v = Math.ceil(lo / yStep) * yStep; v <= hi; v += yStep) yTicks.push(v);
  const xStep = niceStep(maxT / 5);
  const xTicks: number[] = [];
  for (let t = 0; t <= maxT; t += xStep) xTicks.push(t);

  const all = series.map((s, i) => `${i ? "L" : "M"}${x(s.t).toFixed(1)},${y(s.v).toFixed(1)}`).join("");
  let stablePath = "";
  series.forEach((s, i) => {
    if (!s.stable) return;
    const prevStable = i > 0 && series[i - 1].stable;
    stablePath += `${prevStable ? "L" : "M"}${x(s.t).toFixed(1)},${y(s.v).toFixed(1)}`;
  });
  const last = series[series.length - 1];

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="hi-report-svg" role="img" aria-label={`Trend chart in ${unit}`}>
      <rect
        x={PAD.l}
        y={y(Math.min(range[1], hi))}
        width={W - PAD.l - PAD.r}
        height={y(Math.max(range[0], lo)) - y(Math.min(range[1], hi))}
        fill="#047857"
        opacity="0.08"
      />
      {yTicks.map((v) => (
        <g key={v}>
          <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} stroke="#e3e8ec" />
          <text x={PAD.l - 6} y={y(v) + 4} textAnchor="end" fontSize="11" fill="#5b6b7b">
            {v}
          </text>
        </g>
      ))}
      {xTicks.map((t) => (
        <text key={t} x={x(t)} y={H - 8} textAnchor="middle" fontSize="11" fill="#5b6b7b">
          {t}s
        </text>
      ))}
      <path d={all} fill="none" stroke={color} strokeWidth="1.5" strokeDasharray="4 4" opacity="0.45" />
      {stablePath && <path d={stablePath} fill="none" stroke={color} strokeWidth="2.6" strokeLinejoin="round" />}
      <circle cx={x(last.t)} cy={y(last.v)} r="4.5" fill={color} stroke="#fff" strokeWidth="2" />
      <text
        x={Math.min(x(last.t), W - PAD.r - 4)}
        y={y(last.v) - 10}
        textAnchor="end"
        fontSize="12"
        fontWeight="700"
        fill={color}
      >
        {Math.round(last.v)} {unit}
      </text>
    </svg>
  );
}

/** Static copy of the last seconds of a waveform. */
function WaveSnapshot({ samples, color }: { samples: Sample[]; color: string }) {
  if (samples.length < 2) return <p className="hi-report-empty">No waveform was received.</p>;
  const h = 90;
  const t0 = samples[0].t;
  const span = samples[samples.length - 1].t - t0 || 1;
  const vals = samples.map((s) => s.v);
  const min = Math.min(...vals);
  const range = Math.max(...vals) - min || 1;
  const d = samples
    .map((s, i) => `${i ? "L" : "M"}${(((s.t - t0) / span) * W).toFixed(1)},${(8 + (1 - (s.v - min) / range) * (h - 16)).toFixed(1)}`)
    .join("");
  return (
    <svg viewBox={`0 0 ${W} ${h}`} className="hi-report-svg" role="img" aria-label="Waveform snapshot">
      {[1, 2, 3].map((i) => (
        <line key={i} x1="0" x2={W} y1={(h / 4) * i} y2={(h / 4) * i} stroke="#eef2f5" />
      ))}
      <path d={d} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" />
    </svg>
  );
}

function spanSeconds(samples: Sample[]): number {
  return samples.length < 2 ? 0 : Math.round((samples[samples.length - 1].t - samples[0].t) / 1000);
}

function niceStep(raw: number): number {
  const steps = [1, 2, 5, 10, 15, 20, 30, 60, 120];
  return steps.find((s) => s >= raw) ?? Math.ceil(raw / 60) * 60;
}

function fileStamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}
