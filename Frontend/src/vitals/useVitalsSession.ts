import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "react-oidc-context";
import { TraceBuffer } from "./traceBuffer";

/*
 * One live SmartSpectra session over /ws/measure (camera, live readings and waveforms).
 *
 * Input modes (decided by the server):
 *  - "camera":  the SDK opens the camera on the backend machine and sends us preview JPEGs.
 *  - "browser": this page opens the camera and streams frames to the backend.
 */

export type SessionPhase = "idle" | "connecting" | "measuring" | "done" | "error";
export type InputMode = "camera" | "browser";
export type Reading = { value: number | null; stable: boolean };
export type Vitals = { heartRate: Reading; breathingRate: Reading };
export type SessionEnd = { kind: "closed" | "error"; message?: string };

type ServerMessage =
  | { type: "ready"; maxSeconds: number; input: InputMode }
  | { type: "status"; code: number; message: string }
  | {
      type: "metrics";
      heartRate: number | null;
      heartRateStable: boolean;
      breathingRate: number | null;
      breathingRateStable: boolean;
      breathTrace?: [number, number][];
      pulseTrace?: [number, number][];
    }
  | { type: "done"; reason: string }
  | { type: "error"; message: string };

type Session = {
  ws: WebSocket | null;
  stream: MediaStream | null;
  stopFrames: (() => void) | null;
  tick: number | undefined;
  previewUrl: string | null;
};

type Options = {
  /** Called on every metrics message with the merged latest readings. */
  onMetrics?: (vitals: Vitals) => void;
  /** Called when the server or network ends the session (not when stop() is called). */
  onEnd?: (end: SessionEnd) => void;
};

const WS_URL = import.meta.env.VITE_WS_URL;
const MAX_FRAME_WIDTH = 640;
const FPS = 30;
// Pulse is read from tiny skin-colour changes; heavy JPEG compression erases them.
const JPEG_QUALITY = 0.95;

export const EMPTY_VITALS: Vitals = {
  heartRate: { value: null, stable: false },
  breathingRate: { value: null, stable: false },
};

/** Console logging for development only — production builds never print health readings. */
export function debugLog(label: string, data: unknown) {
  if (import.meta.env.DEV) console.log(`%c${label}`, "color:#0f766e;font-weight:bold", data);
}

/** Captures video frames as JPEG and sends [8-byte timestamp µs][JPEG] packets. */
function startFrameLoop(ws: WebSocket, video: HTMLVideoElement): () => void {
  if (!video.videoWidth) return () => {};
  const scale = Math.min(1, MAX_FRAME_WIDTH / video.videoWidth);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => {};

  const t0 = performance.now(); // monotonic clock → valid SDK timestamps
  let busy = false;

  const id = window.setInterval(() => {
    // Skip a frame if the previous one is still encoding or the network is backed up
    if (busy || ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 512 * 1024) return;
    busy = true;
    const timestampUs = (performance.now() - t0) * 1000;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(
      async (blob) => {
        try {
          if (!blob || ws.readyState !== WebSocket.OPEN) return;
          const jpegBytes = new Uint8Array(await blob.arrayBuffer());
          const packet = new Uint8Array(8 + jpegBytes.length);
          new DataView(packet.buffer).setFloat64(0, timestampUs, true);
          packet.set(jpegBytes, 8);
          ws.send(packet);
        } finally {
          busy = false;
        }
      },
      "image/jpeg",
      JPEG_QUALITY,
    );
  }, 1000 / FPS);

  return () => window.clearInterval(id);
}

/** Stops the frame loop, timer, socket and camera. Safe to call more than once. */
function endSession(s: Session, video: HTMLVideoElement | null) {
  s.stopFrames?.();
  s.stopFrames = null;
  window.clearInterval(s.tick);
  s.tick = undefined;
  if (s.ws && s.ws.readyState <= WebSocket.OPEN) s.ws.close(1000);
  s.ws = null;
  s.stream?.getTracks().forEach((t) => t.stop()); // turns the camera light off
  s.stream = null;
  if (video) video.srcObject = null;
  if (s.previewUrl) URL.revokeObjectURL(s.previewUrl);
  s.previewUrl = null;
}

export function useVitalsSession({ onMetrics, onEnd }: Options = {}) {
  const auth = useAuth();
  const videoRef = useRef<HTMLVideoElement>(null);
  const session = useRef<Session>({ ws: null, stream: null, stopFrames: null, tick: undefined, previewUrl: null });
  const traces = useRef({ breath: new TraceBuffer(), pulse: new TraceBuffer() });
  const latest = useRef<Vitals>(EMPTY_VITALS);
  const callbacks = useRef({ onMetrics, onEnd });
  useEffect(() => {
    callbacks.current = { onMetrics, onEnd };
  });

  const [phase, setPhase] = useState<SessionPhase>("idle");
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [vitals, setVitals] = useState<Vitals>(EMPTY_VITALS);
  const [elapsed, setElapsed] = useState(0);
  const [maxSeconds, setMaxSeconds] = useState(60);
  const [inputMode, setInputMode] = useState<InputMode | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  // Always release the camera when leaving the page
  useEffect(() => {
    const s = session.current;
    const video = videoRef.current;
    return () => endSession(s, video);
  }, []);

  const start = useCallback(() => {
    const s = session.current;
    const video = videoRef.current;
    if (!video) return;
    endSession(s, video);

    traces.current.breath.clear();
    traces.current.pulse.clear();
    latest.current = EMPTY_VITALS;
    setError(null);
    setVitals(EMPTY_VITALS);
    setPreviewUrl(null);
    setElapsed(0);
    setPhase("connecting");
    setStatus("Connecting to the measurement server…");

    function fail(ws: WebSocket, message: string) {
      if (s.ws !== ws) return;
      endSession(s, video);
      setError(message);
      setPhase("error");
      callbacks.current.onEnd?.({ kind: "error", message });
    }

    // Browser mode only: open this device's camera and start streaming frames
    async function startBrowserCamera(ws: WebSocket, videoEl: HTMLVideoElement) {
      try {
        s.stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } },
        });
        if (s.ws !== ws) {
          s.stream.getTracks().forEach((t) => t.stop()); // stopped while waiting for permission
          return;
        }
        videoEl.srcObject = s.stream;
        await videoEl.play();
        if (s.ws !== ws) return;
        s.stopFrames = startFrameLoop(ws, videoEl);
        setStatus("Look at the camera and hold still…");
      } catch {
        fail(ws, "Camera access was denied or no camera was found.");
      }
    }

    // WebSocket → auth → server says which input mode it uses
    const ws = new WebSocket(WS_URL);
    ws.binaryType = "arraybuffer";
    s.ws = ws;

    ws.onopen = () => ws.send(JSON.stringify({ type: "auth", token: auth.user?.access_token }));

    ws.onmessage = (event) => {
      if (s.ws !== ws) return;

      // Binary message = preview JPEG from the backend camera (camera mode)
      if (typeof event.data !== "string") {
        const url = URL.createObjectURL(new Blob([event.data as ArrayBuffer], { type: "image/jpeg" }));
        if (s.previewUrl) URL.revokeObjectURL(s.previewUrl);
        s.previewUrl = url;
        setPreviewUrl(url);
        return;
      }

      const msg = JSON.parse(event.data) as ServerMessage;
      if (msg.type !== "metrics") debugLog(`[SmartSpectra] ${msg.type}`, msg);
      switch (msg.type) {
        case "ready": {
          setMaxSeconds(msg.maxSeconds);
          setInputMode(msg.input);
          setPhase("measuring");
          const t0 = Date.now();
          s.tick = window.setInterval(() => setElapsed(Math.floor((Date.now() - t0) / 1000)), 500);
          if (msg.input === "browser") {
            setStatus("Starting camera…");
            void startBrowserCamera(ws, video);
          } else {
            setStatus("Camera is on. Look at the camera and hold still…");
          }
          break;
        }
        case "status":
          setStatus(msg.message);
          break;
        case "metrics": {
          const now = performance.now();
          if (msg.breathTrace?.length) traces.current.breath.push(msg.breathTrace, now);
          if (msg.pulseTrace?.length) traces.current.pulse.push(msg.pulseTrace, now);
          if (msg.heartRate == null && msg.breathingRate == null) break; // waveform-only packet
          const prev = latest.current;
          const next: Vitals = {
            heartRate: msg.heartRate != null ? { value: msg.heartRate, stable: msg.heartRateStable } : prev.heartRate,
            breathingRate:
              msg.breathingRate != null
                ? { value: msg.breathingRate, stable: msg.breathingRateStable }
                : prev.breathingRate,
          };
          latest.current = next;
          setVitals(next);
          callbacks.current.onMetrics?.(next);
          break;
        }
        case "done":
          setStatus(
            msg.reason === "stable"
              ? "Both readings are stable. Measurement complete, camera off."
              : "Time limit reached. Measurement stopped.",
          );
          break;
        case "error":
          fail(ws, msg.message);
          break;
      }
    };

    ws.onerror = () => fail(ws, "Could not reach the measurement server.");

    ws.onclose = () => {
      if (s.ws !== ws) return; // an old session, or one we stopped ourselves
      endSession(s, video);
      setPhase("done");
      callbacks.current.onEnd?.({ kind: "closed" });
    };
  }, [auth.user?.access_token]);

  const stop = useCallback((message = "Stopped.") => {
    endSession(session.current, videoRef.current);
    setPhase("done");
    setStatus(message);
  }, []);

  return {
    videoRef,
    traces,
    phase,
    status,
    setStatus,
    error,
    vitals,
    elapsed,
    maxSeconds,
    inputMode,
    previewUrl,
    running: phase === "connecting" || phase === "measuring",
    start,
    stop,
  };
}
