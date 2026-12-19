"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { domToPng } from "modern-screenshot";
import {
  Keepsake,
  PrintKeepsake,
  TEMPLATES,
  type TemplateId,
  photoCountFor,
} from "./keepsake";
import { renderKeepsakeJpeg, saveImage } from "./save-image";

const PRINTING_ENABLED = process.env.PRINTING_ENABLED === "true";

// Zoom uses the camera's own zoom where the browser offers it (sharpest), and
// otherwise zooms digitally: the preview is enlarged and the photo cropped.
type ZoomRange = { min: number; max: number; step: number; hardware: boolean };
const DIGITAL_ZOOM: ZoomRange = { min: 1, max: 3, step: 0.1, hardware: false };
const MAX_HARDWARE_ZOOM = 5;

function zoomRangeFor(track: MediaStreamTrack | undefined): ZoomRange {
  const zoom = (
    track?.getCapabilities?.() as { zoom?: { min: number; max: number; step?: number } } | undefined
  )?.zoom;
  if (!zoom || !(zoom.max > zoom.min)) return DIGITAL_ZOOM;
  return {
    min: zoom.min,
    max: Math.min(zoom.max, Math.max(zoom.min + 1, MAX_HARDWARE_ZOOM)),
    step: zoom.step || 0.1,
    hardware: true,
  };
}

// One ID per tap on Print. The server turns it into the print service's
// idempotency key, so a retried request never prints twice.
function newPrintJobId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  // randomUUID needs HTTPS; getRandomValues also works on a plain-HTTP LAN address.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export default function Home() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const keepsakeRef = useRef<HTMLDivElement>(null);
  const printSheetRef = useRef<HTMLDivElement>(null);
  const ticketColumnRef = useRef<HTMLDivElement>(null);
  const [template, setTemplate] = useState<TemplateId>("boarding");
  const streamRef = useRef<MediaStream | null>(null);
  const [photos, setPhotos] = useState<string[]>([]);
  const [cameraError, setCameraError] = useState("");
  const [ticketError, setTicketError] = useState("");
  const [cameraReady, setCameraReady] = useState(false);
  // Front cameras are shown and saved mirrored, like a mirror; back cameras
  // are not, so text behind the guest reads the right way round.
  const [mirrored, setMirrored] = useState(true);
  const [canSwitchCamera, setCanSwitchCamera] = useState(false);
  const [switchingCamera, setSwitchingCamera] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [zoomRange, setZoomRange] = useState<ZoomRange>(DIGITAL_ZOOM);
  // Fingers on the camera view, for pinch-to-zoom.
  const pinchRef = useRef<{
    pointers: Map<number, { x: number; y: number }>;
    startDistance: number;
    startZoom: number;
  }>({ pointers: new Map(), startDistance: 0, startZoom: 1 });
  const [printing, setPrinting] = useState(false);
  // Printing needs the staff PIN: tapping Print opens this box first.
  const [pinOpen, setPinOpen] = useState(false);
  const [pin, setPin] = useState("");
  const [pinError, setPinError] = useState("");
  const [printNotice, setPrintNotice] = useState("");
  // The keepsake JPG, made ahead of time so a tap can save it instantly.
  const [prepared, setPrepared] = useState<{
    template: TemplateId;
    photos: string[];
    blob: Blob;
  } | null>(null);

  // Each style needs one or two photos. A 1-photo style uses the first photo
  // when two have been taken.
  const needed = photoCountFor(template);
  const usedPhotos = useMemo(() => photos.slice(0, needed), [photos, needed]);
  const hasPhotos = photos.length >= needed;

  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  function attachStream(stream: MediaStream) {
    streamRef.current = stream;
    if (videoRef.current) videoRef.current.srcObject = stream;
    const track = stream.getVideoTracks()[0];
    const settings = track?.getSettings();
    setMirrored(settings?.facingMode !== "environment");
    // Each camera has its own zoom range, so start every camera zoomed out.
    const range = zoomRangeFor(track);
    setZoomRange(range);
    setZoom(range.min);
    if (range.hardware) applyHardwareZoom(track, range.min);
  }

  function applyHardwareZoom(track: MediaStreamTrack | undefined, level: number) {
    track
      ?.applyConstraints({ advanced: [{ zoom: level } as MediaTrackConstraintSet] })
      .catch(() => {});
  }

  function setZoomLevel(level: number) {
    const steps = Math.round((level - zoomRange.min) / zoomRange.step);
    const next = Math.min(zoomRange.max, Math.max(zoomRange.min, zoomRange.min + steps * zoomRange.step));
    const rounded = Math.round(next * 100) / 100;
    setZoom(rounded);
    if (zoomRange.hardware) applyHardwareZoom(streamRef.current?.getVideoTracks()[0], rounded);
  }

  function handlePointerDown(event: React.PointerEvent<HTMLDivElement>) {
    const pinch = pinchRef.current;
    pinch.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pinch.pointers.size === 2) {
      const [a, b] = [...pinch.pointers.values()];
      pinch.startDistance = Math.hypot(a.x - b.x, a.y - b.y);
      pinch.startZoom = zoom;
    }
  }

  function handlePointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const pinch = pinchRef.current;
    if (!pinch.pointers.has(event.pointerId)) return;
    pinch.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pinch.pointers.size !== 2 || !pinch.startDistance || !cameraReady) return;
    const [a, b] = [...pinch.pointers.values()];
    const distance = Math.hypot(a.x - b.x, a.y - b.y);
    setZoomLevel(pinch.startZoom * (distance / pinch.startDistance));
  }

  function handlePointerEnd(event: React.PointerEvent<HTMLDivElement>) {
    const pinch = pinchRef.current;
    pinch.pointers.delete(event.pointerId);
    if (pinch.pointers.size < 2) pinch.startDistance = 0;
  }

  async function startCamera() {
    setCameraError("");
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError("This browser does not support camera access.");
      return;
    }

    try {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: "user" },
      });
      attachStream(stream);
      setCameraReady(true);
      // Only offer switching when there is another camera to switch to. The
      // list is complete only once camera permission has been given.
      const devices = await navigator.mediaDevices.enumerateDevices();
      setCanSwitchCamera(devices.filter((device) => device.kind === "videoinput").length > 1);
    } catch {
      setCameraError("Camera access is off. Allow camera permission and try again.");
    }
  }

  // Phones: flip between the front and back camera. Computers, which have no
  // "front" or "back": move on to the next webcam in the list.
  async function switchCamera() {
    const current = streamRef.current?.getVideoTracks()[0];
    if (!current || switchingCamera) return;
    setSwitchingCamera(true);
    setCameraError("");

    const currentSettings = current.getSettings();
    const nextFacing = currentSettings.facingMode === "environment" ? "user" : "environment";
    // Some phones can only open one camera at a time, so stop this one first.
    streamRef.current?.getTracks().forEach((track) => track.stop());

    const open = (video: MediaTrackConstraints) =>
      navigator.mediaDevices.getUserMedia({ audio: false, video });

    try {
      let stream: MediaStream;
      try {
        stream = await open({ facingMode: { exact: nextFacing } });
      } catch {
        const cameras = (await navigator.mediaDevices.enumerateDevices()).filter(
          (device) => device.kind === "videoinput",
        );
        const index = cameras.findIndex((camera) => camera.deviceId === currentSettings.deviceId);
        const next = cameras[(index + 1) % cameras.length];
        stream = await open({ deviceId: { exact: next.deviceId } });
      }
      attachStream(stream);
    } catch {
      // Could not open another camera: go back to the one that was working.
      try {
        attachStream(
          await open(
            currentSettings.deviceId
              ? { deviceId: { exact: currentSettings.deviceId } }
              : { facingMode: "user" },
          ),
        );
      } catch {
        setCameraReady(false);
      }
      setCameraError("Could not switch camera. Try again.");
    } finally {
      setSwitchingCamera(false);
    }
  }

  function capturePhoto() {
    const video = videoRef.current;
    if (!video || video.readyState < 2) {
      setCameraError("Wait for the camera preview to appear, then try again.");
      return;
    }

    // Digital zoom keeps the centre of the frame, as the preview shows it.
    const digitalZoom = zoomRange.hardware ? 1 : zoom;
    const sourceWidth = video.videoWidth / digitalZoom;
    const sourceHeight = video.videoHeight / digitalZoom;
    const sourceX = (video.videoWidth - sourceWidth) / 2;
    const sourceY = (video.videoHeight - sourceHeight) / 2;

    const canvas = document.createElement("canvas");
    canvas.width = Math.round(sourceWidth);
    canvas.height = Math.round(sourceHeight);
    const context = canvas.getContext("2d");
    if (!context) {
      setCameraError("Your browser could not capture the photo.");
      return;
    }

    if (mirrored) {
      context.translate(canvas.width, 0);
      context.scale(-1, 1);
    }
    context.drawImage(
      video,
      sourceX,
      sourceY,
      sourceWidth,
      sourceHeight,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    setPhotos((current) =>
      current.length < needed ? [...current, canvas.toDataURL("image/jpeg", 0.9)] : current,
    );
    setCameraError("");

    // On phones the keepsake sits far below the camera: once the last photo is
    // in, bring it into view so the guest sees their result straight away.
    if (photos.length + 1 >= needed && window.matchMedia("(max-width: 780px)").matches) {
      setTimeout(() => {
        ticketColumnRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 100);
    }
  }

  function openPinPrompt() {
    setTicketError("");
    setPrintNotice("");
    setPinError("");
    setPin("");
    setPinOpen(true);
  }

  function closePinPrompt() {
    setPinOpen(false);
    setPin("");
    setPinError("");
  }

  async function printTicket(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const sheet = printSheetRef.current;
    if (!hasPhotos || printing || !sheet || !pin.trim()) return;
    setPrinting(true);
    setTicketError("");
    setPinError("");

    try {
      // PNG, not JPEG: compression ripples around text would print as stray dots.
      const image = await domToPng(sheet, {
        width: sheet.offsetWidth,
        height: sheet.offsetHeight,
        scale: 1,
        backgroundColor: "#ffffff",
      });
      const response = await fetch("/api/print", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image, jobId: newPrintJobId(), pin: pin.trim() }),
      });
      const result = (await response.json()) as {
        error?: string;
        message?: string;
        code?: string;
      };
      if (response.status === 401 || response.status === 429) {
        // Wrong PIN or locked out: keep the box open so staff can try again.
        setPinError(result.error ?? "Wrong PIN.");
        setPin("");
        return;
      }
      if (!response.ok) throw new Error(result.error ?? "The receipt could not be printed.");
      closePinPrompt();
      setPrintNotice(result.message ?? "Sent to the printer.");
    } catch (error) {
      closePinPrompt();
      setTicketError(
        error instanceof Error ? error.message : "The receipt could not be printed.",
      );
    } finally {
      setPrinting(false);
    }
  }

  // Re-made whenever the photos or the style change. Waits a moment so quick
  // style switches don't each start a render.
  useEffect(() => {
    const sheet = keepsakeRef.current;
    if (usedPhotos.length < photoCountFor(template) || !sheet) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      renderKeepsakeJpeg(sheet)
        .then((blob) => {
          if (!cancelled) setPrepared({ template, photos: usedPhotos, blob });
        })
        .catch(() => {});
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [template, usedPhotos]);

  async function downloadTicket() {
    const sheet = keepsakeRef.current;
    if (!hasPhotos || !sheet) return;
    setTicketError("");
    const filename = `little-photo-club-${template}-${new Date().toISOString().slice(0, 10)}.jpg`;
    const ready =
      prepared?.template === template && prepared.photos === usedPhotos ? prepared.blob : null;

    let blob = ready;
    try {
      blob ??= await renderKeepsakeJpeg(sheet);
      await saveImage(blob, filename);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return; // share closed
      if (blob && error instanceof DOMException && error.name === "NotAllowedError") {
        // The image took too long to make, so the phone no longer counts the
        // tap. It is ready now: a second tap saves it straight away.
        setPrepared({ template, photos: usedPhotos, blob });
        setTicketError("Your keepsake is ready. Tap Download again to save it.");
        return;
      }
      setTicketError(
        error instanceof Error ? error.message : "Your keepsake could not be downloaded.",
      );
    }
  }

  const templateLabel = TEMPLATES.find((option) => option.id === template)?.label ?? "keepsake";
  const canPrint = hasPhotos && !printing;

  return (
    <main className="booth">
      <header className="topbar">
        <Link className="brand" href="/" aria-label="Little Photo Club home">
          <span className="brand-mark" aria-hidden="true">
            <span />
          </span>
          <span>little photo club</span>
        </Link>
        <span className="topbar-note">A memory, made to go</span>
      </header>

      <section className="intro">
        <p className="eyebrow">YOUR VERY OWN PHOTO STOP</p>
        <h1>Make a little<br />memory.</h1>
        <p className="intro-copy">
          A snapshot or two, a style you love, and a tiny keepsake to take with you.
        </p>
      </section>

      <section className="studio" aria-label="Photo booth">
        <div className="capture-panel">
          <div className="section-heading">
            <span className="step-number">01</span>
            <div>
              <h2>Step into the frame</h2>
              <p>
                {needed === 1 ? "Take one photo for your keepsake." : "Take two photos for your keepsake."}
              </p>
            </div>
          </div>

          <div
            className={`camera-view${cameraReady ? " is-live" : ""}`}
            onPointerCancel={handlePointerEnd}
            onPointerDown={handlePointerDown}
            onPointerLeave={handlePointerEnd}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerEnd}
          >
            <video
              className={mirrored ? undefined : "is-unmirrored"}
              style={
                { "--zoom": zoomRange.hardware ? 1 : zoom } as React.CSSProperties
              }
              ref={videoRef}
              autoPlay
              muted
              playsInline
            />
            {!cameraReady && (
              <div className="camera-empty">
                <span className="camera-icon" aria-hidden="true">✳</span>
                <span>Your camera will appear here</span>
              </div>
            )}
            {cameraReady && <span className="live-indicator">LIVE</span>}
          </div>

          {cameraReady && (
            <div className="zoom-control">
              <button
                aria-label="Zoom out"
                className="zoom-step"
                disabled={zoom <= zoomRange.min}
                onClick={() => setZoomLevel(zoom - 0.5)}
                type="button"
              >
                −
              </button>
              <input
                aria-label="Zoom"
                max={zoomRange.max}
                min={zoomRange.min}
                onChange={(event) => setZoomLevel(Number(event.target.value))}
                step={zoomRange.step}
                type="range"
                value={zoom}
              />
              <button
                aria-label="Zoom in"
                className="zoom-step"
                disabled={zoom >= zoomRange.max}
                onClick={() => setZoomLevel(zoom + 0.5)}
                type="button"
              >
                +
              </button>
              <span className="zoom-value" aria-live="polite">
                {zoom.toFixed(1)}×
              </span>
            </div>
          )}

          <div className="camera-actions">
            {!cameraReady ? (
              <button className="button button-dark" onClick={startCamera} type="button">
                Turn on camera
              </button>
            ) : (
              <button
                className="button button-dark"
                disabled={hasPhotos}
                onClick={capturePhoto}
                type="button"
              >
                <span aria-hidden="true">◎</span>
                {hasPhotos ? (needed === 1 ? "Photo captured" : "All photos captured") : "Take a photo"}
              </button>
            )}
            {cameraReady && canSwitchCamera && (
              <button
                aria-label="Switch camera"
                className="button button-switch"
                disabled={switchingCamera}
                onClick={switchCamera}
                title="Switch camera"
                type="button"
              >
                <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20">
                  <path
                    d="M4 8h3l2-3h6l2 3h3v11H4z M9.5 13.5a2.5 2.5 0 0 0 4.6 1.3 M14.5 12.5a2.5 2.5 0 0 0-4.6-1.3 M14.6 15.6l-.5-.8.9-.2 M9.4 10.4l.5.8-.9.2"
                    fill="none"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="1.6"
                  />
                </svg>
              </button>
            )}
            <span className="photo-count">
              {Math.min(photos.length, needed)} / {needed} {needed === 1 ? "photo" : "photos"}
            </span>
          </div>
          {cameraError && <p className="message error-message">{cameraError}</p>}

          <div
            className="photo-progress"
            aria-label={`${Math.min(photos.length, needed)} of ${needed} photos captured`}
          >
            {Array.from({ length: needed }, (_, index) => (
              <span className={index < photos.length ? "complete" : ""} key={index}>
                {photos[index] ?                 <Image
                  src={photos[index]}
                  alt={`Captured photo ${index + 1}`}
                  width={400}
                  height={400}
                  unoptimized
                /> : index + 1}
              </span>
            ))}
            <p>
              {hasPhotos
                ? "Lovely. Your keepsake is ready."
                : needed === 1
                  ? "One pose is all it takes."
                  : "One pose, then one more."}
            </p>
          </div>
          {photos.length > 0 && (
            <button className="retake-button" onClick={() => setPhotos([])} type="button">
              Start over
            </button>
          )}
        </div>

        <div className="ticket-column" ref={ticketColumnRef}>
          <div className="section-heading ticket-heading">
            <span className="step-number">02</span>
            <div>
              <h2>Your keepsake</h2>
              <p>
                {PRINTING_ENABLED
                  ? "Pick a style, then print or download it."
                  : "Pick a style, then download it."}
              </p>
            </div>
          </div>

          <div className="template-picker" role="radiogroup" aria-label="Keepsake style">
            {TEMPLATES.map((option) => (
              <button
                aria-checked={template === option.id}
                className={`template-option${template === option.id ? " is-active" : ""}`}
                key={option.id}
                onClick={() => setTemplate(option.id)}
                role="radio"
                type="button"
              >
                {option.label}
                <small>{option.photoCount === 1 ? "1 photo" : "2 photos"}</small>
              </button>
            ))}
          </div>

          <Keepsake template={template} photos={usedPhotos} sheetRef={keepsakeRef} />
          {PRINTING_ENABLED && (
            <>
              <PrintKeepsake template={template} photos={usedPhotos} sheetRef={printSheetRef} />
              {pinOpen ? (
                <form className="pin-prompt" onSubmit={printTicket}>
                  <label htmlFor="print-pin">Staff PIN to print</label>
                  <div className="pin-row">
                    <input
                      autoComplete="off"
                      autoFocus
                      disabled={printing}
                      id="print-pin"
                      inputMode="numeric"
                      maxLength={12}
                      onChange={(event) => setPin(event.target.value)}
                      placeholder="••••"
                      type="password"
                      value={pin}
                    />
                    <button
                      className="button button-print"
                      disabled={!canPrint || !pin.trim()}
                      type="submit"
                    >
                      {printing ? "Printing…" : "Print"}
                    </button>
                  </div>
                  {pinError && <p className="message error-message">{pinError}</p>}
                  <button
                    className="pin-cancel"
                    disabled={printing}
                    onClick={closePinPrompt}
                    type="button"
                  >
                    Cancel
                  </button>
                </form>
              ) : (
                <button
                  className="button button-print"
                  disabled={!canPrint}
                  onClick={openPinPrompt}
                  type="button"
                >
                  <span aria-hidden="true">↗</span>
                  {`Print my ${templateLabel.toLowerCase()}`}
                </button>
              )}
            </>
          )}
          <button
            className={`button button-download${PRINTING_ENABLED ? "" : " is-first"}`}
            disabled={!hasPhotos}
            onClick={downloadTicket}
            type="button"
          >
            <span aria-hidden="true">↓</span>
            Download as JPG
          </button>
          {ticketError && <p className="message error-message">{ticketError}</p>}
          {printNotice && !ticketError && <p className="message success-message">{printNotice}</p>}
          {!hasPhotos && !ticketError && (
            <p className="print-hint">
              {needed === 1 ? "Take a photo" : "Take both photos"} to{" "}
              {PRINTING_ENABLED ? "print or download." : "download."}
            </p>
          )}
        </div>
      </section>

      <footer className="page-footer">
        <span>TAKE A DEEP BREATH. YOU LOOK GREAT.</span>
        <span>MADE WITH A LITTLE MAGIC <b>✳</b></span>
      </footer>
    </main>
  );
}
