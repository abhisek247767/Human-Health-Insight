import { useRef, useState } from "react";
import { useApi } from "../api/useApi";
import { Waveform } from "../components/Waveform";
import { VitalsReport, type ReportData, type ReportPoint } from "../components/VitalsReport";
import { debugLog, EMPTY_VITALS, useVitalsSession, type Reading, type Vitals } from "../vitals/useVitalsSession";
import {
  ActivityIcon,
  BreathIcon,
  CameraIcon,
  CheckIcon,
  FaceScanIcon,
  HeartIcon,
  SparkleIcon,
  StopIcon,
} from "../components/HealthIcons";
import "../styles/health.css";

type Urgency = "none" | "checkup" | "urgent";
type Insight = {
  urgency: Urgency;
  summary: string;
  tips: string[];
  source: "ai" | "rules";
  model: string | null;
  disclaimer: string;
};

const BREATH_SNAPSHOT_MS = 15_000;
const PULSE_SNAPSHOT_MS = 6_000;

/** Seconds since a performance.now() start time (kept outside the component: it reads the clock). */
function secondsSince(start: number) {
  return Math.round((performance.now() - start) / 100) / 10;
}

export default function Measure() {
  const api = useApi();
  // Readings over time for the report (this session only, kept in memory)
  const recording = useRef<{ startWall: Date; startPerf: number; points: ReportPoint[]; latest: Vitals } | null>(null);
  const [report, setReport] = useState<ReportData | null>(null);

  function record(v: Vitals) {
    const r = recording.current;
    if (!r) return;
    r.latest = v;
    r.points.push({
      t: secondsSince(r.startPerf),
      hr: v.heartRate.value,
      hrStable: v.heartRate.stable,
      br: v.breathingRate.value,
      brStable: v.breathingRate.stable,
    });
  }

  function buildReport() {
    const r = recording.current;
    recording.current = null;
    if (!r || !r.points.length) return;
    const { breath, pulse } = session.traces.current;
    const lastBreath = breath.lastTime;
    const lastPulse = pulse.lastTime;
    setReport({
      startedAt: r.startWall,
      durationS: Math.max(1, Math.round(secondsSince(r.startPerf))),
      heartRate: r.latest.heartRate,
      breathingRate: r.latest.breathingRate,
      points: r.points,
      breathWave: lastBreath == null ? [] : breath.range(lastBreath - BREATH_SNAPSHOT_MS, lastBreath),
      pulseWave: lastPulse == null ? [] : pulse.range(lastPulse - PULSE_SNAPSHOT_MS, lastPulse),
    });
  }

  const session = useVitalsSession({ onMetrics: record, onEnd: buildReport });
  const { phase, status, error, vitals, elapsed, maxSeconds, inputMode, previewUrl, videoRef, traces, running } = session;

  const [consent, setConsent] = useState(false);
  const [insight, setInsight] = useState<Insight | null>(null);
  const [insightLoading, setInsightLoading] = useState(false);
  const [insightError, setInsightError] = useState<string | null>(null);

  async function getInsights() {
    setInsightLoading(true);
    setInsightError(null);
    try {
      // Only stable readings are used — an unsettled value can be far off and cause false alarms.
      const result = await api<Insight>("/api/insights", {
        method: "POST",
        body: JSON.stringify({
          heartRate: vitals.heartRate.stable ? vitals.heartRate.value : null,
          breathingRate: vitals.breathingRate.stable ? vitals.breathingRate.value : null,
        }),
      });
      debugLog(`[LLM insight] source=${result.source}${result.model ? ` model=${result.model}` : ""}`, result);
      setInsight(result);
    } catch (e) {
      debugLog("[LLM insight] request failed", e);
      setInsightError((e as Error).message);
    } finally {
      setInsightLoading(false);
    }
  }

  function start() {
    setInsight(null);
    setInsightError(null);
    setReport(null);
    session.start();
    recording.current = { startWall: new Date(), startPerf: performance.now(), points: [], latest: EMPTY_VITALS };
  }

  function stop() {
    session.stop();
    buildReport();
  }

  const hasReadings = vitals.heartRate.value != null || vitals.breathingRate.value != null;
  const hasStableReadings =
    (vitals.heartRate.value != null && vitals.heartRate.stable) ||
    (vitals.breathingRate.value != null && vitals.breathingRate.stable);
  const unstableNames = [
    vitals.heartRate.value != null && !vitals.heartRate.stable ? "heart rate" : null,
    vitals.breathingRate.value != null && !vitals.breathingRate.stable ? "breathing rate" : null,
  ].filter(Boolean);

  const showVideo = inputMode === "browser" && running;
  const showPreview = inputMode === "camera" && running && !!previewUrl;
  const progress = Math.min(100, (elapsed / maxSeconds) * 100);
  const emptyText = running
    ? "Camera is on, getting ready…"
    : phase === "done"
      ? "Measurement finished. Camera is off."
      : "Camera is off";

  return (
    <main className="hi-page">
      <div className="hi-container">
        <header className="hi-page-head">
          <div className="hi-head-icon">
            <ActivityIcon size={26} />
          </div>
          <div>
            <h1 className="hi-title">Measure your vitals</h1>
            <p className="hi-subtitle">Wellness readings only. This is not a medical diagnosis.</p>
          </div>
        </header>

        <div className="hi-grid-2">
          {/* ---------- Camera ---------- */}
          <section className="hi-card">
            <div className="hi-camera">
              {/* Browser mode: live <video>. Kept mounted (hidden) so the ref always exists. */}
              <video
                ref={videoRef}
                muted
                playsInline
                className="hi-camera-media"
                style={{ display: showVideo ? "block" : "none" }}
              />
              {/* Camera mode: preview JPEGs sent by the backend's SmartSpectra camera */}
              {showPreview && <img src={previewUrl} alt="Camera preview" className="hi-camera-media" />}

              {!showVideo && !showPreview && (
                <div className="hi-camera-empty">
                  <FaceScanIcon size={56} />
                  <span>{emptyText}</span>
                </div>
              )}

              {running && (
                <>
                  <span className="hi-corner tl" />
                  <span className="hi-corner tr" />
                  <span className="hi-corner bl" />
                  <span className="hi-corner br" />
                </>
              )}
              {phase === "measuring" && (
                <span className="hi-live">
                  <span className="hi-live-dot" />
                  LIVE · {elapsed}s
                </span>
              )}
            </div>

            {phase === "measuring" && (
              <>
                <div className="hi-progress" aria-hidden="true">
                  <div className="hi-progress-fill" style={{ width: `${progress}%` }} />
                </div>
                <p className="hi-hint">Stops automatically when both readings are stable (max {maxSeconds}s).</p>
              </>
            )}

            {status && (
              <p className="hi-status" aria-live="polite">
                <FaceScanIcon size={18} />
                {status}
              </p>
            )}
          </section>

          {/* ---------- Readings & controls ---------- */}
          <section className="hi-card hi-stack">
            <h2 className="hi-card-title" style={{ margin: 0 }}>
              Your readings
            </h2>
            <ReadingCard
              kind="heart"
              label="Heart rate"
              unit="bpm"
              reading={vitals.heartRate}
              live={phase === "measuring"}
            />
            <ReadingCard
              kind="breath"
              label="Breathing rate"
              unit="breaths/min"
              reading={vitals.breathingRate}
              live={phase === "measuring"}
            />

            {error && (
              <p role="alert" className="hi-alert">
                {error}
              </p>
            )}

            {running ? (
              <div className="hi-actions">
                <button className="hi-btn hi-btn-danger" onClick={stop}>
                  <StopIcon size={18} />
                  Stop
                </button>
              </div>
            ) : (
              <>
                <label className="hi-consent">
                  <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                  <span>I agree to use my camera. Video is processed live and not stored.</span>
                </label>
                <div className="hi-actions">
                  <button className="hi-btn hi-btn-primary" disabled={!consent} onClick={start}>
                    <CameraIcon size={18} />
                    {phase === "idle" ? "Start measurement" : "Measure again"}
                  </button>
                  {hasStableReadings && !insight && (
                    <button className="hi-btn hi-btn-secondary" onClick={getInsights} disabled={insightLoading}>
                      <SparkleIcon size={18} />
                      {insightLoading ? "Thinking…" : "Get health tips"}
                    </button>
                  )}
                </div>
              </>
            )}

            {!running && hasReadings && !insight && unstableNames.length > 0 && (
              <p className="hi-note">
                {hasStableReadings
                  ? `The ${unstableNames.join(" and ")} did not stabilize, so it won't be used for tips.`
                  : "Readings did not stabilize. Sit still in good light and measure again for tips."}
              </p>
            )}
            {insightError && (
              <p role="alert" className="hi-alert">
                {insightError}
              </p>
            )}
          </section>
        </div>

        {(running || hasReadings) && (
          <section className="hi-card hi-stack">
            <h2 className="hi-card-title" style={{ margin: 0 }}>
              <ActivityIcon />
              Live signals
            </h2>
            <p className="hi-hint" style={{ margin: 0 }}>
              Your breathing and pulse waveforms, read from tiny movements and skin-colour changes in the video.
            </p>
            <div className="hi-wave-grid">
              <Waveform
                traces={traces}
                kind="pulse"
                label="Pulse"
                color="#fb7185"
                windowSeconds={6}
                gridSeconds={0.5}
                height={120}
                live={running}
                value={vitals.heartRate.value}
                unit="bpm"
                stable={vitals.heartRate.stable}
              />
              <Waveform
                traces={traces}
                kind="breath"
                label="Breathing"
                color="#38bdf8"
                windowSeconds={20}
                gridSeconds={2}
                height={120}
                live={running}
                value={vitals.breathingRate.value}
                unit="/min"
                stable={vitals.breathingRate.stable}
              />
            </div>
          </section>
        )}

        {report && !running && (
          <VitalsReport
            report={report}
            insight={insight}
            tipsAction={
              hasStableReadings && (
                <button className="hi-btn hi-btn-secondary" onClick={getInsights} disabled={insightLoading}>
                  <SparkleIcon size={18} />
                  {insightLoading ? "Thinking…" : "Add AI health tips"}
                </button>
              )
            }
          />
        )}
      </div>
    </main>
  );
}

function ReadingCard({
  kind,
  label,
  unit,
  reading,
  live,
}: {
  kind: "heart" | "breath";
  label: string;
  unit: string;
  reading: Reading;
  live: boolean;
}) {
  const hasValue = reading.value != null;
  return (
    <div className={`hi-reading ${kind}${live && hasValue ? " live" : ""}`}>
      <div className="hi-reading-icon">{kind === "heart" ? <HeartIcon size={26} /> : <BreathIcon size={26} />}</div>
      <div>
        <div className="hi-reading-label">{label}</div>
        <div className="hi-reading-value">
          {hasValue ? Math.round(reading.value!) : "—"}
          <span className="hi-unit">{unit}</span>
        </div>
        {hasValue && (
          <span className={`hi-badge ${reading.stable ? "ok" : "warn"}`}>
            {reading.stable ? (
              <>
                <CheckIcon size={12} /> Stable reading
              </>
            ) : (
              "Stabilizing…"
            )}
          </span>
        )}
      </div>
    </div>
  );
}
