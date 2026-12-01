// Wedding Film — guest camera page. Reachable at /photos/:token.
// No auth required. Mobile-first.
//
// Camera strategy:
//   The camera IS the page. On every device we ask for getUserMedia straight
//   away and the shutter takes the shot in one tap — no native "Take Photo /
//   Photo Library" sheet in between, which used to cost a guest two taps and a
//   decision per photo. Uploading an existing picture stays reachable, but as
//   the small bottom-left affordance it deserves rather than the default path.
//   When getUserMedia is refused or absent (WKWebView in-app browsers block it
//   silently) we fall back to <input type="file"> as the shutter, which always
//   works.
//
// States:
//   loading       — registering device / fetching album
//   not_found     — 404 or closed film
//   disabled      — is_upload_enabled = false
//   landing       — first-ever visit; cover photo, one "Open camera" CTA
//   name_capture  — first visit; ask guest's name
//   viewfinder    — live camera or file-picker; shot counter visible
//   developing    — reveal_at is in the future; countdown shown
//   gallery       — reveal_at passed; grid of photos
//   limit_reached — shots_per_guest exhausted
//   demo_developed — /camera/try only: the visitor's own demo shots, "developed"
//
// Demo mode (/camera/try, the "Try it" QR on the /camera landing page) runs
// this exact viewfinder against a local, made-up film. Nothing is registered
// or uploaded: the queue settles each shot on the phone, and running out of
// frames (or tapping Develop) shows the reveal a guest would get.

import { parseIsoDate } from "@shared/planning_timeline";
import type { FilmAesthetic, FilmUpload, PhotoAlbumPublic } from "@shared/types";
import { FILM_FILTERS } from "@shared/types";
import {
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  ImagePlus,
  RotateCcw,
  Share2,
  SwitchCamera,
  Timer,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { photoAlbumApi } from "../lib/endpoints";
import { deleteShot, listShots, putShot } from "../lib/film_outbox";
import {
  activePreset,
  crossedDetent,
  digitalCrop,
  findUltraWideDeviceId,
  formatZoom,
  maxZoom,
  minZoom,
  pinchZoom,
  planZoom,
  type ZoomRange,
  zoomPresets,
} from "../lib/camera_zoom";
import { ANALOG_PREVIEW_FILTER } from "../lib/analog";
import { haptic } from "../lib/haptics";
import { compressPickedImage, renderShot } from "../lib/shot_compress";
import { intlLocale } from "../lib/format";
import { type Locale, useT } from "../lib/i18n";

// ─── device / session persistence ────────────────────────────────────────────

function getDeviceId(token: string): string {
  const key = `weddly.film.${token}.device_id`;
  const stored = localStorage.getItem(key);
  if (stored) return stored;
  const id = crypto.randomUUID();
  localStorage.setItem(key, id);
  return id;
}

function getStoredName(token: string): string | null {
  const v = localStorage.getItem(`weddly.film.${token}.name`);
  return v !== null && v !== "" ? v : null;
}

function storeName(token: string, name: string): void {
  localStorage.setItem(`weddly.film.${token}.name`, name);
}

function getStoredEmail(token: string): string | null {
  const v = localStorage.getItem(`weddly.film.${token}.email`);
  return v !== null && v !== "" ? v : null;
}

function storeEmail(token: string, email: string): void {
  localStorage.setItem(`weddly.film.${token}.email`, email);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const HEIF_MIME_TYPES = new Set([
  "image/heic",
  "image/heif",
  "image/heic-sequence",
  "image/heif-sequence",
]);

function isHeifFile(file: File): boolean {
  return HEIF_MIME_TYPES.has(file.type.toLowerCase()) || /\.hei[cf]$/i.test(file.name);
}

// ─── device detection ─────────────────────────────────────────────────────────

// True on phones/tablets. Only decides chrome (which affordances make sense),
// never whether we try the live camera — we always do.
function isMobileDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  return /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || navigator.maxTouchPoints > 1;
}

// True when the page is running inside an in-app browser (Instagram, WhatsApp,
// Facebook, TikTok…). Those block getUserMedia, so the live viewfinder will
// fail there and we point the guest at Safari.
function isInAppBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  return /Instagram|FBAN|FBAV|Twitter|Line\/|Musical\.ly|micromessenger/i.test(ua);
}

// ─── page states ─────────────────────────────────────────────────────────────

type PageState =
  | { kind: "loading" }
  | { kind: "not_found" }
  // Register-device is IP rate-limited, and a whole wedding shares one venue
  // wifi (so one public IP). Telling that guest their link is dead would be a
  // lie they can't recover from — "try again in a moment" is the truth.
  | { kind: "busy" }
  | { kind: "preview_unavailable" }
  | { kind: "disabled" }
  // First-ever visit: one screen, one CTA, before any form. Returning guests
  // (storedName !== null) skip straight past it into name_capture/viewfinder.
  | { kind: "landing"; album: PhotoAlbumPublic }
  | { kind: "name_capture"; album: PhotoAlbumPublic }
  | { kind: "returning_welcome"; album: PhotoAlbumPublic; guestName: string; shotCount: number }
  | { kind: "viewfinder"; album: PhotoAlbumPublic; guestName: string | null; shotCount: number }
  | { kind: "developing"; album: PhotoAlbumPublic }
  | { kind: "gallery"; album: PhotoAlbumPublic; uploads: FilmUpload[] }
  | { kind: "limit_reached"; album: PhotoAlbumPublic }
  | { kind: "demo_developed"; album: PhotoAlbumPublic; files: File[] };

// Frames on the demo roll: enough to feel the counter move, few enough that
// the reveal arrives while the visitor is still curious.
const DEMO_SHOTS = 8;

function demoAlbum(displayName: string): PhotoAlbumPublic {
  return {
    displayName,
    weddingDate: null,
    slug: null,
    title: null,
    shotsPerGuest: DEMO_SHOTS,
    isUploadEnabled: true,
    eventEndsAt: null,
    revealAt: null,
    filmAesthetic: "analog",
    coverImageUrl: null,
    promptsEnabled: true,
    welcomeMessage: null,
  };
}

// ─── sharing ─────────────────────────────────────────────────────────────────

/** The native share sheet, or WhatsApp where there is none: the two ways a
 *  guest actually passes a link round a table. */
function shareFilmLink(title: string): void {
  const url = window.location.href;
  if (navigator.share) {
    navigator.share({ title, url }).catch(() => {});
  } else {
    window.open(`https://wa.me/?text=${encodeURIComponent(url)}`, "_blank", "noopener");
  }
}

// ─── CSS filter helper ────────────────────────────────────────────────────────

function filterStyle(aesthetic: FilmAesthetic): string {
  return FILM_FILTERS[aesthetic] ?? "none";
}

/** Time until the film closes, in the guest's language: "4 nap 23 ó",
 *  "4d 23h". The platform's narrow units, so no locale has to translate them. */
function formatFilmCountdown(ms: number, locale: Locale): string {
  const unit = (n: number, u: "day" | "hour" | "minute") =>
    new Intl.NumberFormat(intlLocale(locale), {
      style: "unit",
      unit: u,
      unitDisplay: "narrow",
    }).format(n);
  const d = Math.floor(Math.max(0, ms) / 86_400_000);
  const h = Math.floor((ms % 86_400_000) / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  if (d > 0) return `${unit(d, "day")} ${unit(h, "hour")}`;
  if (h > 0) return `${unit(h, "hour")} ${unit(m, "minute")}`;
  return unit(Math.max(0, m), "minute");
}

// The app locale, not the device's. A Hungarian guest reading a Hungarian page
// on an en-US phone was getting "13 September 2026" mid-sentence.
function formatRevealDate(value: string | number, locale: Locale): string {
  // A bare YYYY-MM-DD (the wedding date) is a calendar day, so parse it at
  // local midnight; as UTC it prints the day before west of UTC.
  const d = typeof value === "string" ? (parseIsoDate(value) ?? new Date(value)) : new Date(value);
  return d.toLocaleDateString(intlLocale(locale), {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

// The kicker over every guest screen: the couple's names and the day. Never
// the couple's internal album title (it can leak working names like "Test"),
// and no "Wedding film" label: the guest is holding the camera, they know.
function guestKicker(album: PhotoAlbumPublic, locale: Locale): string {
  return album.weddingDate
    ? `${album.displayName} · ${formatRevealDate(album.weddingDate, locale)}`
    : album.displayName;
}

// ─── sub-components ──────────────────────────────────────────────────────────

// Every non-camera screen is the same black sheet: one big bold line, one quiet
// line under it, one action. No cards, no step chips, no footnotes.
function FilmSheet({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col justify-center bg-ink-950 px-6 pb-[max(2rem,env(safe-area-inset-bottom))] pt-16 text-paper-50">
      <div className="mx-auto w-full max-w-sm text-center">{children}</div>
    </div>
  );
}

function SheetKicker({
  album,
  className = "mb-8",
}: { album: PhotoAlbumPublic; className?: string }) {
  const { locale } = useT();
  return (
    <p
      className={`${className} font-grotesk text-[10px] font-semibold uppercase tracking-[0.32em] text-paper-50/50`}
    >
      {guestKicker(album, locale)}
    </p>
  );
}

function SheetTitle({ children }: { children: React.ReactNode }) {
  return (
    <h1 className="font-grotesk text-[34px] font-bold leading-[1.08] tracking-[-0.02em] text-paper-50">
      {children}
    </h1>
  );
}

function SheetBody({ children }: { children: React.ReactNode }) {
  return <p className="mt-3 text-[15px] leading-relaxed text-paper-50/55">{children}</p>;
}

const PRIMARY_BTN =
  "w-full rounded-2xl bg-paper-50 py-4 font-grotesk text-[16px] font-bold text-ink-950 transition-transform active:scale-[0.98] disabled:opacity-40";
const GHOST_BTN =
  "w-full rounded-2xl border border-paper-50/20 py-4 font-grotesk text-[16px] font-semibold text-paper-50/80 transition-colors hover:bg-paper-50/5";

// Slim sticky bar shown when the couple opens the guest screens with ?preview=1,
// so they can tell at a glance they are looking at the guest-facing view.
function PreviewBanner({ label }: { label?: string }) {
  const { t } = useT();
  return (
    <div
      role="status"
      className="pointer-events-none fixed left-0 right-0 top-0 z-50 flex justify-center px-3 pt-[max(0.5rem,env(safe-area-inset-top))]"
    >
      <span className="rounded-full border border-paper-50/30 bg-umber-700 px-3 py-1.5 text-[11px] font-grotesk font-bold uppercase tracking-[0.1em] text-paper-50 shadow-lg">
        {label ?? t("photos.preview_banner")}
      </span>
    </div>
  );
}

// ─── onboarding: the camera first, a popup over it ────────────────────────────
// The guest lands on the viewfinder itself, already live, with the welcome as
// a frosted card floating over it. The camera opened here is a preview only:
// nothing can be captured until the name step is done and the real viewfinder
// takes over (permission is already granted by then, so it opens instantly).
// No camera (blocked, desktop, in-app browser) falls back to the cover photo.

/** The camera top picture, shown on a guest landing whose film has no cover of
 *  its own yet, so the screen is never a bare black field. */
const WEDDLY_LANDING_PHOTO = "/demo/hero-day.jpg";

function CameraBackdrop({ coverUrl, enabled }: { coverUrl: string | null; enabled: boolean }) {
  // The couple's ?preview=1 never opens a camera (a look must not prompt).
  const { videoRef, status } = useCamera("environment", enabled);
  const live = status === "live";
  return (
    <div className="absolute inset-0 overflow-hidden bg-black" aria-hidden="true">
      {coverUrl && (
        <img
          src={coverUrl}
          alt=""
          className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-700 ${
            live ? "opacity-0" : "opacity-100"
          }`}
        />
      )}
      <video
        ref={videoRef}
        playsInline
        muted
        autoPlay
        className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-700 ${
          live ? "opacity-100" : "opacity-0"
        }`}
      />
      {/* Viewfinder corners: says "camera" before a word is read. */}
      <div className="pointer-events-none absolute inset-x-6 top-[max(1.5rem,env(safe-area-inset-top))] bottom-[45%]">
        {[
          "left-0 top-0 border-l border-t rounded-tl-xl",
          "right-0 top-0 border-r border-t rounded-tr-xl",
          "left-0 bottom-0 border-l border-b rounded-bl-xl",
          "right-0 bottom-0 border-r border-b rounded-br-xl",
        ].map((pos) => (
          <span key={pos} className={`absolute h-6 w-6 border-paper-50/60 ${pos}`} />
        ))}
      </div>
      <div className="absolute inset-0 bg-gradient-to-b from-black/25 via-black/10 to-black/75" />
    </div>
  );
}

function CameraPopup({
  preview,
  children,
}: {
  preview: boolean;
  children: React.ReactNode;
}) {
  return (
    <>
      {preview && <PreviewBanner />}
      <div className="relative min-h-dvh overflow-hidden bg-black text-paper-50">{children}</div>
    </>
  );
}

function PopupCard({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="relative flex min-h-dvh flex-col items-center justify-end px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-16">
      <div
        role="dialog"
        aria-label={label}
        className="w-full max-w-sm animate-fade-in-up rounded-[28px] border border-paper-50/10 bg-ink-950/55 px-6 pb-6 pt-8 text-center shadow-[0_24px_80px_-12px_rgba(0,0,0,0.6)] backdrop-blur-2xl"
      >
        {children}
      </div>
    </div>
  );
}

const POPUP_TITLE = "font-serif text-[34px]  leading-[1.05] tracking-[-0.01em] text-paper-50";
const POPUP_INPUT =
  "w-full rounded-2xl border border-paper-50/10 bg-paper-50/[0.07] px-5 py-3.5 text-center font-grotesk text-[16px] font-medium text-paper-50 placeholder-paper-50/35 outline-none transition-colors focus:border-paper-50/30 focus:bg-paper-50/[0.12]";

// ─── live camera hook ─────────────────────────────────────────────────────────
// Runs on every device. `blocked` covers both a hard refusal and a browser that
// has no getUserMedia at all — the caller falls back to the file picker either
// way, so the two need no distinction.
//
// "live" means the video is PAINTING, not merely that getUserMedia resolved.
// Between those two moments the element still reports videoWidth 0, so a shutter
// tap would have captured a blank frame; the guest would have sent a black
// rectangle and had no idea. A stream that never delivers a frame within
// FIRST_FRAME_TIMEOUT_MS is treated as blocked, which routes the guest to the
// file picker instead of leaving them on a spinner forever.

const FIRST_FRAME_TIMEOUT_MS = 5000;

type CameraStatus = "starting" | "live" | "blocked" | "preview";
type Facing = "environment" | "user";

/** The `zoom` range a track reports, where the browser exposes one. */
function trackZoomRange(track: MediaStreamTrack | undefined): ZoomRange | null {
  const caps = track?.getCapabilities?.() as { zoom?: { min?: number; max?: number } } | undefined;
  const zoom = caps?.zoom;
  if (!zoom || typeof zoom.min !== "number" || typeof zoom.max !== "number") return null;
  return zoom.max > zoom.min ? { min: zoom.min, max: zoom.max } : null;
}

/** `lens` picks the separate ultra-wide back camera (see lib/camera_zoom);
 *  "main" is whatever `facing` resolves to. */
/** `attempt` is bumped by the guest's "try the camera again": the only way
 *  back from a refusal they have since undone in Settings, short of a reload. */
function useCamera(facing: Facing, enabled = true, lens: "main" | "ultra" = "main", attempt = 0) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [status, setStatus] = useState<CameraStatus>(enabled ? "starting" : "preview");
  // The MAIN back lens's hardware zoom range, and the ultra-wide's device id.
  // Both are only knowable once a stream is live (labels need permission).
  const [mainZoomRange, setMainZoomRange] = useState<ZoomRange | null>(null);
  const [ultraDeviceId, setUltraDeviceId] = useState<string | null>(null);
  // Set when the ultra-wide refused to open, so the caller drops back to the
  // main lens and stops offering 0.5 rather than showing a lens it isn't.
  const [ultraFailed, setUltraFailed] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setStatus("preview");
      return;
    }
    const supported =
      typeof navigator !== "undefined" &&
      typeof navigator.mediaDevices?.getUserMedia === "function";
    if (!supported) {
      setStatus("blocked");
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setStatus((s) => (s === "live" ? s : "starting"));
    const wantUltra = lens === "ultra" && facing === "environment" && ultraDeviceId !== null;

    navigator.mediaDevices
      .getUserMedia({
        video: {
          ...(wantUltra
            ? { deviceId: { exact: ultraDeviceId } }
            : { facingMode: { ideal: facing } }),
          width: { ideal: 1920 },
          height: { ideal: 1440 },
        },
        audio: false,
      })
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        // Swap only once the replacement is in hand, so a failed flip leaves
        // the guest looking at the camera they already had.
        streamRef.current?.getTracks().forEach((track) => track.stop());
        streamRef.current = stream;
        if (!wantUltra) {
          setMainZoomRange(
            facing === "environment" ? trackZoomRange(stream.getVideoTracks()[0]) : null,
          );
          // Look for the ultra-wide once per back-camera stream. Labels only
          // exist after permission, which is why this is here and not upfront.
          if (facing === "environment") {
            void navigator.mediaDevices
              .enumerateDevices?.()
              .then((devices) => {
                if (!cancelled) setUltraDeviceId(findUltraWideDeviceId(devices));
              })
              .catch(() => {});
          }
        }
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        void video.play().catch(() => {});
        const onFrame = () => {
          if (!cancelled && video.videoWidth > 0) setStatus("live");
        };
        video.addEventListener("loadedmetadata", onFrame);
        video.addEventListener("canplay", onFrame);
        onFrame();
        timer = setTimeout(() => {
          if (!cancelled && video.videoWidth === 0) setStatus("blocked");
        }, FIRST_FRAME_TIMEOUT_MS);
      })
      .catch(() => {
        if (cancelled) return;
        if (wantUltra) setUltraFailed(true);
        setStatus((s) => (s === "live" ? s : "blocked"));
      });

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // ultraDeviceId is read, not reacted to: finding it must not reopen the
    // camera, only a lens change the guest asked for does.
  }, [enabled, facing, lens, attempt]);

  useEffect(
    () => () => {
      streamRef.current?.getTracks().forEach((track) => track.stop());
    },
    [],
  );

  /** Grab the current frame as a JPEG. The aesthetic is deliberately NOT baked
   *  in: it is stored as metadata and re-applied at display time, so painting
   *  it here would apply it twice. `mirror` matches the flipped selfie preview
   *  so the saved shot is what the guest actually framed.
   *
   *  `renderShot` draws the frame straight at its final size (long edge
   *  1600px) and encodes it under 1 MB, on a canvas of its own: see
   *  lib/shot_compress, which a gallery pick goes through as well. */
  const capture = useCallback(async (mirror: boolean, digitalZoom = 1): Promise<File | null> => {
    const video = videoRef.current;
    if (!video) return null;
    // No frame yet — better to do nothing than to send a black rectangle.
    if (video.videoWidth === 0 || video.videoHeight === 0) return null;
    const blob = await renderShot(video, video.videoWidth, video.videoHeight, {
      mirror,
      crop: digitalCrop(video.videoWidth, video.videoHeight, digitalZoom),
    });
    return blob ? new File([blob], "shot.jpg", { type: "image/jpeg" }) : null;
  }, []);

  // Hardware zoom, coalesced: a pinch asks for a new value every frame, and
  // applyConstraints is async, so only the latest wanted value is ever sent
  // and never more than one at a time.
  const zoomWanted = useRef<number | null>(null);
  const zoomBusy = useRef(false);
  const setHardwareZoom = useCallback((value: number) => {
    zoomWanted.current = value;
    if (zoomBusy.current) return;
    zoomBusy.current = true;
    void (async () => {
      try {
        while (zoomWanted.current !== null) {
          const next = zoomWanted.current;
          zoomWanted.current = null;
          const track = streamRef.current?.getVideoTracks()[0];
          if (!track) break;
          await track
            .applyConstraints({ advanced: [{ zoom: next } as MediaTrackConstraintSet] })
            .catch(() => {});
        }
      } finally {
        zoomBusy.current = false;
      }
    })();
  }, []);

  return {
    videoRef,
    status,
    capture,
    mainZoomRange,
    ultraDeviceId: ultraFailed ? null : ultraDeviceId,
    setHardwareZoom,
  };
}

// ─── outbox drain off the viewfinder ─────────────────────────────────────────
// A returning guest does not always land on the camera: "welcome back", the
// developing countdown and the full-roll screen have no viewfinder, and the
// countdown has no way back to one. Shots an earlier visit left in the outbox
// are sent from those screens too, quietly, one at a time. A shot the server
// refuses for good is forgotten; anything else stays for the next visit. If
// the guest opens the camera meanwhile, the viewfinder restores what is left,
// and the server's client_shot_id dedupe makes any overlap a no-op.

function useOutboxDrain(token: string, album: PhotoAlbumPublic | null) {
  useEffect(() => {
    if (!album || !token) return;
    let cancelled = false;
    void (async () => {
      for (const shot of await listShots(token)) {
        if (cancelled) return;
        try {
          await photoAlbumApi.upload(
            token,
            new File([shot.blob], "shot.jpg", { type: shot.blob.type }),
            { deviceId: shot.deviceId, filterApplied: "analog", clientShotId: shot.id },
          );
          void deleteShot(shot.id);
        } catch (err: unknown) {
          const status = (err as { status?: unknown })?.status;
          const code = (err as { detail?: { code?: string } })?.detail?.code;
          const permanent =
            code === "shot_limit" ||
            code === "heic_not_supported" ||
            status === 400 ||
            status === 413;
          if (permanent) void deleteShot(shot.id);
          // Offline, rate-limited or a closed film: stop, and leave the rest
          // in order for the next visit.
          else return;
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, album]);
}

// ─── upload queue ─────────────────────────────────────────────────────────────
// Capture and upload are deliberately decoupled: a shot is captured instantly
// (a canvas snapshot, no network) and handed to a background queue, so a slow
// venue wifi never blocks the shutter — the whole point of "continuous
// shooting". The queue uploads one item at a time (photo ordering, and the
// backend's own per-device rate bucket, both want that), retries a transient
// failure with backoff, and keeps trying once the browser's `online` event
// fires again for anything that gave up. A genuinely bad file (HEIC, over
// size, the shot cap) fails once and never retries.
//
// The queue is also mirrored to IndexedDB (lib/film_outbox), because memory
// does not survive the tab: a shot leaves the outbox only once the server has
// it or has refused the file for good, and the next visit to the same film
// resends whatever is left. Each shot's id is its `client_shot_id`, so a
// resend of an upload that did land is answered with the same photo.

const MAX_UPLOAD_ATTEMPTS = 4;
const RETRY_BACKOFF_MS = [1200, 3000, 6000];
// Hold the shutter this long before it starts firing repeatedly.
const BURST_HOLD_MS = 320;
const BURST_INTERVAL_MS = 330;
// A 429 that is NOT the shot cap is the per-device upload bucket: the server
// will take the shot, just not yet. That is a wait, never a failure, so it
// neither spends an attempt nor ends in a red "tap to retry" thumbnail. A
// guest shooting a whole roll back to back used to lose every frame past the
// bucket's burst to exactly that.
const RATE_LIMIT_WAIT_MS = 4000;
const QUEUE_DISPLAY_MAX = 4;
const QUEUE_RETAIN_MAX = 20;

interface QueueItem {
  /** Also the outbox key and the upload's `client_shot_id`. */
  id: string;
  /** The device the shot was taken under; a restored shot keeps its own. */
  deviceId: string;
  file: File;
  previewUrl: string;
  status: "queued" | "uploading" | "retrying" | "failed" | "done";
  attempts: number;
  /** A network blip or a full rate bucket is worth retrying; a rejected file
   *  or a full shot cap never will be, no matter how many times it's tried. */
  retryable: boolean;
  errorMessage?: string;
}

// ─── rotating capture prompts (dev-note §4) ──────────────────────────────────
// Content is a fixed curated set, picked and rotated entirely client-side —
// the couple only controls the on/off switch (`album.promptsEnabled`). Kept
// client-side on purpose: it respects the GUEST's own locale via useT, which
// the backend has no way to know for an anonymous visitor.

const PROMPT_KEYS = [
  "photos.prompt_1",
  "photos.prompt_2",
  "photos.prompt_3",
  "photos.prompt_4",
  "photos.prompt_5",
  "photos.prompt_6",
  "photos.prompt_7",
  "photos.prompt_8",
] as const;

const PROMPT_ROTATE_MS = 8000;

function shuffled<T>(items: readonly T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j] as T, copy[i] as T];
  }
  return copy;
}

/** Cycles through a shuffled pass of every prompt before reshuffling, so nine
 *  guests in a row never see the same one first and no prompt repeats twice
 *  running. Returns null when prompts are off, which callers render nothing for. */
function useRotatingPrompt(enabled: boolean): string | null {
  const { t } = useT();
  const orderRef = useRef<string[]>(shuffled(PROMPT_KEYS));
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    const id = setInterval(() => {
      setIndex((i) => {
        const next = i + 1;
        if (next < orderRef.current.length) return next;
        orderRef.current = shuffled(PROMPT_KEYS);
        return 0;
      });
    }, PROMPT_ROTATE_MS);
    return () => clearInterval(id);
  }, [enabled]);

  if (!enabled) return null;
  return t(orderRef.current[index] ?? PROMPT_KEYS[0]);
}

// ─── exposure counter ─────────────────────────────────────────────────────────
// A disposable camera's frame wheel: capped films count DOWN the shots left,
// uncapped ones count up the shots taken. The neighbours stay visible, faded
// under a mask, and the strip rolls one cell per shot, so the number moving is
// itself the confirmation that the frame was spent.

const COUNTER_CELL_PX = 28;

function ExposureCounter({ value, max }: { value: number; max: number }) {
  const { t } = useT();
  const numbers = useMemo(
    () =>
      max > 0
        ? Array.from({ length: max + 1 }, (_, i) => max - i)
        : Array.from({ length: value + 2 }, (_, i) => i),
    [max, value],
  );
  const index = max > 0 ? max - value : value;
  return (
    <div className="flex flex-col items-start" aria-live="polite">
      <div
        className="relative h-9 overflow-hidden"
        style={{
          width: COUNTER_CELL_PX * 3,
          maskImage: "linear-gradient(to right, transparent, black 30%, black 70%, transparent)",
        }}
      >
        <div
          className="absolute inset-y-0 left-0 flex items-center transition-transform duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none"
          style={{ transform: `translateX(${(1 - index) * COUNTER_CELL_PX}px)` }}
          aria-hidden="true"
        >
          {numbers.map((n, i) => (
            <span
              key={n}
              className={`text-center font-serif  tabular-nums transition-[opacity,color] duration-300 ${
                i === index ? "text-[26px] text-paper-50" : "text-[20px] text-paper-50/35"
              }`}
              style={{ width: COUNTER_CELL_PX }}
            >
              {n}
            </span>
          ))}
        </div>
      </div>
      <span className="font-grotesk text-[10px] font-semibold uppercase tracking-[0.18em] text-paper-50/45">
        <span className="sr-only">{value} </span>
        {max > 0 ? t("photos.shots_left") : t("photos.shots_taken")}
      </span>
    </div>
  );
}

// ─── viewfinder ───────────────────────────────────────────────────────────────

function Viewfinder({
  album,
  guestName,
  shotCount,
  token,
  preview,
  demo = false,
  onShotTaken,
  onLimitReached,
  onDemoDevelop,
}: {
  album: PhotoAlbumPublic;
  guestName: string | null;
  shotCount: number;
  token: string;
  preview: boolean;
  /** /camera/try: shots settle locally instead of uploading. */
  demo?: boolean;
  onShotTaken: (newCount: number) => void;
  onLimitReached: () => void;
  /** Demo only: the roll is spent or the visitor tapped Develop. */
  onDemoDevelop?: (files: File[]) => void;
}) {
  const { t, locale } = useT();
  const mobile = isMobileDevice();
  const inApp = isInAppBrowser();
  const promptText = useRotatingPrompt(album.promptsEnabled && !preview);
  const [facing, setFacing] = useState<Facing>("environment");
  // Host preview must not even request camera permission. It renders the same
  // chrome with a clearly marked, inert viewfinder instead.
  const [lens, setLens] = useState<"main" | "ultra">("main");
  const [cameraAttempt, setCameraAttempt] = useState(0);
  const { videoRef, status, capture, mainZoomRange, ultraDeviceId, setHardwareZoom } = useCamera(
    facing,
    !preview,
    lens,
    cameraAttempt,
  );
  // Zoom as the guest sees it (0.5x, 1x, 1.6x...). lib/camera_zoom maps it
  // onto the ultra-wide lens, the track's own zoom, or a centred crop. The
  // selfie camera has no hardware zoom or ultra-wide here: crop only.
  const [zoom, setZoom] = useState(1);
  const backZoom = facing === "environment" ? mainZoomRange : null;
  const backUltra = facing === "environment" ? ultraDeviceId : null;
  const zoomRange = { min: minZoom(backZoom, backUltra), max: maxZoom(backZoom) };
  const plan = planZoom(zoom, backZoom, backUltra);
  const presets = zoomPresets(zoomRange.min);
  const digitalZoom = plan.lens === "main" ? plan.digital : 1;
  useEffect(() => setLens(plan.lens), [plan.lens]);
  // Re-sent whenever the main lens's stream (re)opens, since a new stream
  // starts back at its own 1x.
  useEffect(() => {
    if (lens === "main" && plan.hardware !== null) setHardwareZoom(plan.hardware);
  }, [lens, plan.hardware, mainZoomRange, setHardwareZoom]);
  // The ultra-wide refused to open: its 0.5 is gone, so is this zoom.
  useEffect(() => {
    if (zoom < zoomRange.min) setZoom(zoomRange.min);
  }, [zoom, zoomRange.min]);

  // Two fingers on the viewfinder zoom it. Without a logical multi-camera a
  // pinch stays on the main lens (from 1x up): switching lenses reopens the
  // camera, which mid-gesture would flicker, so 0.5 is a tap, not a pinch.
  const pinchRef = useRef<{ distance: number; zoom: number; last: number } | null>(null);
  const [pinching, setPinching] = useState(false);
  const pinchRange =
    backZoom && backZoom.min < 1
      ? zoomRange
      : { min: Math.max(1, zoomRange.min), max: zoomRange.max };
  function fingerSpread(touches: React.TouchList): number {
    const a = touches[0];
    const b = touches[1];
    return a && b ? Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) : 0;
  }
  function handleTouchStart(e: React.TouchEvent) {
    if (e.touches.length !== 2 || status !== "live") return;
    const start = Math.max(zoom, pinchRange.min);
    pinchRef.current = { distance: fingerSpread(e.touches), zoom: start, last: start };
    setPinching(true);
  }
  function handleTouchMove(e: React.TouchEvent) {
    const pinch = pinchRef.current;
    if (!pinch || e.touches.length !== 2) return;
    const next = pinchZoom(pinch.zoom, pinch.distance, fingerSpread(e.touches), pinchRange);
    // A tick at 1x, 2x and at either end, like the phone's own camera.
    if (crossedDetent(pinch.last, next, presets, pinchRange)) haptic("select");
    pinch.last = next;
    setZoom(next);
  }
  function handleTouchEnd(e: React.TouchEvent) {
    if (e.touches.length < 2) {
      pinchRef.current = null;
      setPinching(false);
    }
  }
  function tapZoom(p: number) {
    if (p !== zoom) haptic("select");
    setZoom(p);
  }
  /** The roll is full: a small celebration under the guest's thumb. */
  function reachLimit() {
    haptic("success");
    onLimitReached();
  }
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [flash, setFlash] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The queue's CONTENTS live in a ref, not state — every mutation is
  // synchronous (append, status flip, drop) and `bump()` is the one signal
  // that tells React to re-render off the ref's current values. This sidesteps
  // stale closures in the async upload loop that a plain useState queue would
  // otherwise hit.
  const queueRef = useRef<QueueItem[]>([]);
  const [, setQueueTick] = useState(0);
  const unmountedRef = useRef(false);
  const bump = useCallback(() => {
    if (!unmountedRef.current) setQueueTick((v) => v + 1);
  }, []);
  const processingRef = useRef(false);
  // Set once a successful upload reports the guest is at their cap, so the
  // queue loop and any in-progress burst stop reaching for a device that's
  // about to be swapped out for the limit_reached screen.
  const limitReachedRef = useRef(false);
  // Every shot, the first included, is confirmed by a quiet auto-dismissing
  // toast. Nothing ever covers the lens between shots: a guest can shoot the
  // whole roll back to back without a single tap to get back to the camera.
  const [toastCount, setToastCount] = useState<number | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deviceId = preview || demo ? "" : getDeviceId(token);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      if (toastTimer.current) clearTimeout(toastTimer.current);
      for (const item of queueRef.current) URL.revokeObjectURL(item.previewUrl);
    };
  }, []);

  function shareInvite() {
    shareFilmLink(album.displayName);
  }

  const live = status === "live";
  const blocked = status === "blocked";
  // Shots leave the phone already developed (lib/analog), so a thumbnail of
  // one needs no filter; only the live viewfinder needs the CSS stand-in.
  const cssFilter = "none";
  const max = album.shotsPerGuest ?? 0;
  const pendingCount = queueRef.current.filter(
    (i) => i.status === "queued" || i.status === "uploading" || i.status === "retrying",
  ).length;
  const latestShot = queueRef.current.at(-1);

  function demoFiles(): File[] {
    return queueRef.current.filter((i) => i.status === "done").map((i) => i.file);
  }

  function handleUploadSuccess(newShotCount: number) {
    if (demo && album.shotsPerGuest !== null && newShotCount >= album.shotsPerGuest) {
      limitReachedRef.current = true;
      haptic("success");
      onDemoDevelop?.(demoFiles());
      return;
    }
    if (album.shotsPerGuest !== null && newShotCount >= album.shotsPerGuest) {
      limitReachedRef.current = true;
      reachLimit();
      return;
    }
    onShotTaken(newShotCount);
    // The demo sends nothing, so it confirms nothing: the rolling frame
    // counter is its feedback, and the reveal is its payoff.
    if (demo) return;
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToastCount(newShotCount);
    toastTimer.current = setTimeout(() => setToastCount(null), 1600);
  }

  /** Resolves once the item is settled one way or another: done, waiting out
   *  a retry backoff (re-queued for the next loop pass), or permanently
   *  failed. Never throws — every branch of `photoAlbumApi.upload` rejecting
   *  is handled here. */
  async function uploadOne(item: QueueItem) {
    if (demo) {
      // A beat of "sending" so the thumbnail's spinner reads as real, then
      // settle it on the phone. Nothing leaves the device.
      await new Promise((resolve) => setTimeout(resolve, 350));
      if (unmountedRef.current) return;
      item.status = "done";
      bump();
      handleUploadSuccess(queueRef.current.filter((i) => i.status === "done").length);
      return;
    }
    try {
      const result = await photoAlbumApi.upload(token, item.file, {
        deviceId: item.deviceId,
        guestName: guestName ?? undefined,
        filterApplied: "analog",
        preview,
        clientShotId: item.id,
      });
      item.status = "done";
      void deleteShot(item.id);
      bump();
      handleUploadSuccess(result.shotCount);
    } catch (err: unknown) {
      const httpStatus =
        typeof (err as { status?: unknown })?.status === "number"
          ? (err as { status: number }).status
          : null;
      const code = (err as { detail?: { code?: string } })?.detail?.code;

      // Every branch below that sets `retryable = false` for the FILE (the cap,
      // HEIC, size, type) also forgets it on disk: resending it next visit
      // gets the same answer. Anything else (a closed film, a 5xx run that
      // exhausted its tries) stays in the outbox for the next visit.
      if (code === "shot_limit") {
        item.status = "failed";
        item.retryable = false;
        void deleteShot(item.id);
        bump();
        // Nothing else already queued behind this guest's cap can succeed
        // either — fail them now instead of burning a request each to find out.
        for (const other of queueRef.current) {
          if (other.status === "queued") {
            other.status = "failed";
            other.retryable = false;
            void deleteShot(other.id);
          }
        }
        limitReachedRef.current = true;
        bump();
        reachLimit();
        return;
      }
      if (code === "heic_not_supported") {
        item.status = "failed";
        item.retryable = false;
        item.errorMessage = t("photos.error_heic");
        void deleteShot(item.id);
        bump();
        return;
      }
      if (httpStatus === 413) {
        item.status = "failed";
        item.retryable = false;
        item.errorMessage = t("photos.error_too_large");
        void deleteShot(item.id);
        bump();
        return;
      }
      if (httpStatus === 400) {
        item.status = "failed";
        item.retryable = false;
        item.errorMessage = t("photos.error_bad_type");
        void deleteShot(item.id);
        bump();
        return;
      }
      if (httpStatus === 429) {
        item.status = "retrying";
        bump();
        await new Promise((resolve) => setTimeout(resolve, RATE_LIMIT_WAIT_MS));
        if (unmountedRef.current) return;
        item.status = "queued";
        bump();
        return;
      }
      // No status at all means fetch() itself threw — no connectivity, and
      // 5xx is hopefully transient. Both are worth retrying.
      const retryable = httpStatus === null || httpStatus >= 500;
      item.attempts += 1;
      if (retryable && item.attempts <= MAX_UPLOAD_ATTEMPTS) {
        item.status = "retrying";
        bump();
        await new Promise((resolve) =>
          setTimeout(resolve, RETRY_BACKOFF_MS[item.attempts - 1] ?? RETRY_BACKOFF_MS.at(-1)),
        );
        if (unmountedRef.current) return;
        // Back on the queue for the loop's next pass. If we're still offline
        // the upload will fail again immediately and re-arm; no busy-loop —
        // the 'online' listener is what wakes a fully exhausted item back up.
        item.status = navigator.onLine ? "queued" : "failed";
        bump();
        return;
      }
      item.status = "failed";
      item.retryable = retryable;
      item.errorMessage = t("photos.error_generic");
      bump();
    }
  }

  async function runQueue() {
    if (processingRef.current) return;
    processingRef.current = true;
    try {
      for (;;) {
        if (unmountedRef.current || limitReachedRef.current) return;
        const next = queueRef.current.find((i) => i.status === "queued");
        if (!next) return;
        next.status = "uploading";
        bump();
        await uploadOne(next);
      }
    } finally {
      processingRef.current = false;
    }
  }

  /** Bounds memory by dropping the oldest SETTLED shots. A shot still owed to
   *  the server is never dropped, or a long burst offline would quietly forget
   *  its first frames until the next visit. */
  function pruneQueue() {
    let excess = queueRef.current.length - QUEUE_RETAIN_MAX;
    if (excess <= 0) return;
    const kept: QueueItem[] = [];
    for (const item of queueRef.current) {
      const settled = item.status === "done" || (item.status === "failed" && !item.retryable);
      if (excess > 0 && settled) {
        URL.revokeObjectURL(item.previewUrl);
        excess -= 1;
      } else {
        kept.push(item);
      }
    }
    queueRef.current = kept;
  }

  function appendToQueue(id: string, itemDeviceId: string, file: File) {
    queueRef.current = [
      ...queueRef.current,
      {
        id,
        deviceId: itemDeviceId,
        file,
        previewUrl: URL.createObjectURL(file),
        status: "queued",
        attempts: 0,
        retryable: true,
      },
    ];
    pruneQueue();
    bump();
    void runQueue();
  }

  function enqueueCapture(file: File) {
    if (preview || limitReachedRef.current) return;
    // There is no HEVC/libheif decoder in either runtime. Fail before sending
    // multi-megabyte iPhone originals, while the backend independently sniffs
    // the bytes so renamed/spoofed files receive the same specific guidance.
    if (isHeifFile(file)) {
      haptic("error");
      setError(t("photos.error_heic"));
      return;
    }
    // Optimistic cap check so a burst doesn't spend requests it already knows
    // will fail; the LAST legitimate upload's own server response is what
    // authoritatively flips the screen via handleUploadSuccess.
    if (max > 0 && shotCount + pendingCount >= max) return;
    setError(null);
    setFlash(true);
    setTimeout(() => setFlash(false), 120);
    const id = crypto.randomUUID();
    // Written before the upload starts; the upload does not wait on it. A
    // delete for a fast upload waits for this write (see film_outbox), so
    // nothing is left behind.
    if (!demo) void putShot({ id, token, deviceId, blob: file, createdAt: Date.now() });
    appendToQueue(id, deviceId, file);
  }

  // Resend whatever an earlier visit to this film left behind. Merged by id,
  // so a shot captured in the moment before this resolves isn't queued twice.
  useEffect(() => {
    if (preview || demo) return;
    let cancelled = false;
    void listShots(token).then((shots) => {
      if (cancelled || unmountedRef.current) return;
      for (const shot of shots) {
        if (queueRef.current.some((i) => i.id === shot.id)) continue;
        const file = new File([shot.blob], "shot.jpg", { type: shot.blob.type });
        appendToQueue(shot.id, shot.deviceId, file);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [token]);

  function retryQueueItem(id: string) {
    const item = queueRef.current.find((i) => i.id === id);
    if (!item || item.status !== "failed" || !item.retryable) return;
    item.status = "queued";
    item.attempts = 0;
    bump();
    void runQueue();
  }

  // Anything that gave up while offline gets one more try the moment the
  // browser tells us connectivity is back — a guest at a venue with patchy
  // wifi shouldn't have to notice and tap retry themselves.
  useEffect(() => {
    function handleOnline() {
      let changed = false;
      for (const item of queueRef.current) {
        if (item.status === "failed" && item.retryable) {
          item.status = "queued";
          item.attempts = 0;
          changed = true;
        }
      }
      if (changed) {
        bump();
        void runQueue();
      }
    }
    window.addEventListener("online", handleOnline);
    return () => window.removeEventListener("online", handleOnline);
  }, []);

  // A shot still queued/uploading/retrying when the guest tries to leave is a
  // shot that never reaches the couple — worth the native "are you sure".
  useEffect(() => {
    function handleBeforeUnload(e: BeforeUnloadEvent) {
      const hasPending = queueRef.current.some(
        (i) => i.status === "queued" || i.status === "uploading" || i.status === "retrying",
      );
      if (hasPending) {
        e.preventDefault();
        e.returnValue = "";
      }
    }
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, []);

  function openPicker() {
    if (preview) return;
    fileInputRef.current?.click();
  }

  async function captureOnce() {
    if (preview || limitReachedRef.current || !live) return;
    if (max > 0 && shotCount + pendingCount >= max) return;
    // Before the await: on iPhone the haptic only plays inside the tap.
    haptic("shutter");
    const file = await capture(facing === "user", digitalZoom);
    if (file) enqueueCapture(file);
  }

  // Tap = one shot. Hold = a burst, firing every BURST_INTERVAL_MS until
  // release. Pointer events drive the hold; the native click that follows a
  // mouse/touch release (and the only event a keyboard Enter/Space produces)
  // is what fires the single-tap capture — `burstEngaged` is the flag that
  // stops that same click from ALSO firing once a hold already has.
  const pressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const burstIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const burstEngagedRef = useRef(false);

  function stopBurst() {
    if (pressTimerRef.current) {
      clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
    }
    if (burstIntervalRef.current) {
      clearInterval(burstIntervalRef.current);
      burstIntervalRef.current = null;
    }
  }

  useEffect(() => stopBurst, []);

  function handleShutterPointerDown() {
    if (preview || !live) return;
    burstEngagedRef.current = false;
    pressTimerRef.current = setTimeout(() => {
      burstEngagedRef.current = true;
      // A firmer buzz says "burst" before the frames start.
      haptic("tap");
      void captureOnce();
      burstIntervalRef.current = setInterval(() => void captureOnce(), BURST_INTERVAL_MS);
    }, BURST_HOLD_MS);
  }

  async function handleShutterClick() {
    if (preview) return;
    stopBurst();
    if (burstEngagedRef.current) {
      burstEngagedRef.current = false;
      return;
    }
    if (live) {
      await captureOnce();
      return;
    }
    // No live camera: the native sheet is the only way to reach the lens.
    openPicker();
  }

  // A gallery pick goes through the camera's own pipeline (1600px, under
  // 1 MB) before it is queued. An undecodable file comes back unchanged, so
  // the HEIC guidance in enqueueCapture still fires where it can't convert.
  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) enqueueCapture(await compressPickedImage(file));
  }

  function handleQueueThumbTap(item: QueueItem) {
    if (item.status !== "failed") return;
    if (item.retryable) {
      haptic("tap");
      retryQueueItem(item.id);
    } else if (item.errorMessage) {
      haptic("error");
      setError(item.errorMessage);
    }
  }

  const remaining = album.eventEndsAt ? Math.max(0, album.eventEndsAt - Date.now()) : null;

  return (
    // One true black across bar, viewfinder and controls — a bluish ink-950
    // chrome against a black frame reads as two panels stitched together.
    // A camera, not a page: no text selection on a held shutter, no "Save
    // image" sheet on a long-pressed thumbnail, no grey flash on a tap.
    // On a laptop (the /camera/try demo, a couple previewing) it keeps a
    // phone's proportions instead of stretching the frame edge to edge.
    <div className="min-h-dvh bg-black">
      <div className="mx-auto flex min-h-dvh w-full max-w-[520px] select-none flex-col bg-black [-webkit-tap-highlight-color:transparent] [-webkit-touch-callout:none]">
        {preview && <PreviewBanner />}
        {demo && <PreviewBanner label={t("photos.demo_banner")} />}

        {/* ── Top bar: who + how many left, nothing else ─────────────── */}
        <div
          className={`flex items-center gap-3 px-5 pb-3 ${
            demo || preview
              ? "pt-[calc(max(0.5rem,env(safe-area-inset-top))+2.5rem)]"
              : "pt-[max(0.9rem,env(safe-area-inset-top))]"
          }`}
        >
          <p className="min-w-0 flex-1 truncate font-grotesk text-[15px] font-bold tracking-[-0.01em] text-paper-50">
            {album.displayName}
          </p>
          {remaining !== null && (
            <span
              title={t("photos.closes_in", { time: formatFilmCountdown(remaining, locale) })}
              className="flex shrink-0 items-center gap-1 font-grotesk text-[13px] font-medium tabular-nums text-paper-50/45"
            >
              <Timer size={13} strokeWidth={2} aria-hidden="true" />
              <span className="sr-only">
                {t("photos.closes_in", { time: formatFilmCountdown(remaining, locale) })}
              </span>
              <span aria-hidden="true">{formatFilmCountdown(remaining, locale)}</span>
            </span>
          )}
          {demo ? (
            <button
              type="button"
              onClick={() => onDemoDevelop?.(demoFiles())}
              disabled={shotCount === 0}
              className="min-h-9 shrink-0 rounded-full bg-paper-50 px-4 font-grotesk text-[13px] font-bold text-ink-950 transition-[transform,opacity] duration-150 ease-out active:scale-[0.97] disabled:opacity-0"
            >
              {t("photos.demo_develop")}
            </button>
          ) : (
            <button
              type="button"
              onClick={shareInvite}
              disabled={preview}
              aria-label={t("photos.invite_aria")}
              title={t("photos.invite_aria")}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-paper-50/10 text-paper-50 transition-colors active:bg-paper-50/20 disabled:opacity-40"
            >
              <Share2 size={16} aria-hidden="true" />
            </button>
          )}
        </div>

        {/* ── Viewfinder ─────────────────────────────────────────────── */}
        <div
          className="relative mx-2 flex-1 touch-none overflow-hidden rounded-[28px] bg-ink-950"
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onTouchCancel={handleTouchEnd}
          style={{ minHeight: "50vh" }}
        >
          <video
            ref={videoRef}
            playsInline
            muted
            className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-300 ${
              live ? "opacity-100" : "opacity-0"
            }`}
            style={{
              filter: ANALOG_PREVIEW_FILTER,
              // The same centred crop renderShot applies to the saved shot.
              transform: `${facing === "user" ? "scaleX(-1) " : ""}scale(${digitalZoom})`,
              // A tapped preset glides there; a pinch follows the fingers 1:1.
              transition:
                pinching || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
                  ? "opacity 300ms"
                  : "opacity 300ms, transform 260ms cubic-bezier(0.23, 1, 0.32, 1)",
            }}
          />

          {live && (
            <>
              <div className="viewfinder-vignette" aria-hidden="true" />
              <div className="viewfinder-grain" aria-hidden="true" />
              {demo && <div className="demo-light-leak" aria-hidden="true" />}
            </>
          )}

          {/* Starting up — quiet, no copy. */}
          {status === "starting" && (
            <div className="absolute inset-0 flex items-center justify-center">
              <span className="h-8 w-8 animate-spin rounded-full border-2 border-paper-50/20 border-t-paper-50/70" />
            </div>
          )}

          {/* Preview is intentionally inert: no camera permission and no file picker. */}
          {preview && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 px-8 text-center">
              <Camera className="h-10 w-10 text-paper-50/45" aria-hidden="true" />
              <span className="font-grotesk text-[22px] font-bold leading-tight text-paper-50">
                {t("photos.preview_camera_heading")}
              </span>
              <span className="max-w-xs text-[14px] leading-relaxed text-paper-50/60">
                {t("photos.preview_camera_sub")}
              </span>
            </div>
          )}

          {/* Camera refused / absent: say so, then two real buttons. The whole
            panel used to be one invisible button, which nobody guesses. */}
          {blocked && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 px-8 text-center">
              <Camera className="h-10 w-10 text-paper-50/30" aria-hidden="true" />
              <span className="font-grotesk text-[22px] font-bold leading-tight text-paper-50">
                {t("photos.camera_blocked")}
              </span>
              <span className="max-w-xs text-[14px] leading-relaxed text-paper-50/50">
                {inApp && mobile
                  ? t("photos.camera_blocked_inapp")
                  : t("photos.camera_blocked_sub")}
              </span>
              <div className="mt-3 flex w-full max-w-[260px] flex-col gap-2">
                <button
                  type="button"
                  onClick={openPicker}
                  className="min-h-12 rounded-full bg-paper-50 px-5 font-grotesk text-[15px] font-bold text-ink-950 transition-transform active:scale-[0.98]"
                >
                  {t("photos.pick_photo")}
                </button>
                {!inApp && (
                  <button
                    type="button"
                    onClick={() => setCameraAttempt((n) => n + 1)}
                    className="min-h-12 rounded-full border border-paper-50/20 px-5 font-grotesk text-[15px] font-semibold text-paper-50/80 transition-colors active:bg-paper-50/10"
                  >
                    {t("photos.camera_retry")}
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Flash */}
          <div
            className="pointer-events-none absolute inset-0 bg-white transition-opacity duration-100"
            style={{ opacity: flash ? 0.9 : 0 }}
          />

          {/* Error */}
          {error && (
            <div className="absolute left-4 right-4 top-4" role="alert">
              <button
                type="button"
                onClick={() => setError(null)}
                aria-label={`${error} ${t("common.dismiss")}`}
                className="flex w-full items-start gap-3 rounded-2xl bg-red-950/85 px-4 py-3 text-left text-[14px] font-medium leading-snug text-red-200 backdrop-blur-sm"
              >
                <span className="min-w-0 flex-1">{error}</span>
                <X size={16} className="mt-0.5 shrink-0 opacity-70" aria-hidden="true" />
              </button>
            </div>
          )}

          {/* Quiet per-shot confirmation for every shot. It fades on its own so
            shooting stays continuous, no tap needed to get back to the lens. */}
          {toastCount !== null && !error && (
            <div
              role="status"
              className="pointer-events-none absolute inset-x-0 top-4 flex justify-center"
            >
              <span className="flex items-center gap-1.5 rounded-full bg-black/60 px-3.5 py-1.5 font-grotesk text-[13px] font-semibold text-paper-50 backdrop-blur-sm">
                <Check size={14} aria-hidden="true" />
                {t("photos.sent_toast")} · {toastCount}
              </span>
            </div>
          )}

          {/* Recent shots — proof they landed, and where a stuck one can be
            retried. Uploading/retrying show a spinner or an amber dot; a
            permanently failed one shows why (bad file) or offers a retry
            (network) right on the thumbnail — no separate screen for it. */}
          {/* The latest shot lives by the shutter; this strip only surfaces the
            ones that still need attention (retrying, or failed). */}
          {/* Zoom: 0.5 only where the phone has the lens for it. The selected
            pill reads the live value (1.6×), like the phone's own camera. */}
          {live && (
            <div
              className={`absolute inset-x-0 flex justify-center ${
                queueRef.current.some((i) => i.status === "retrying" || i.status === "failed")
                  ? "bottom-20"
                  : "bottom-4"
              }`}
            >
              <div className="flex items-center gap-1 rounded-full bg-black/40 p-1 backdrop-blur-sm">
                {presets.map((p) => {
                  const selected = activePreset(zoom, presets) === p;
                  return (
                    <button
                      key={p}
                      type="button"
                      onClick={() => tapZoom(p)}
                      aria-label={t("photos.zoom_to").replace("{{n}}", formatZoom(p))}
                      aria-pressed={selected}
                      className={`flex items-center justify-center rounded-full font-grotesk font-bold tabular-nums transition-[width,height,background-color] duration-150 ${
                        selected
                          ? "h-9 min-w-9 bg-black/60 px-1.5 text-[12px] text-amber-300"
                          : "h-7 min-w-7 px-1 text-[11px] text-paper-50"
                      }`}
                    >
                      {selected ? `${formatZoom(zoom)}×` : formatZoom(p)}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {queueRef.current.some((i) => i.status === "retrying" || i.status === "failed") && (
            <div className="absolute bottom-4 right-4 flex gap-2">
              {queueRef.current
                .filter((i) => i.status === "retrying" || i.status === "failed")
                .slice(-QUEUE_DISPLAY_MAX)
                .map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleQueueThumbTap(item)}
                    disabled={item.status !== "failed"}
                    aria-label={
                      item.status === "failed" && item.retryable
                        ? t("photos.queue_retry")
                        : undefined
                    }
                    className="relative h-14 w-14 shrink-0 overflow-hidden rounded-2xl border-2 border-paper-50/25 shadow-lg disabled:cursor-default"
                  >
                    <img
                      src={item.previewUrl}
                      alt=""
                      aria-hidden="true"
                      className="h-full w-full object-cover"
                      style={{ filter: cssFilter }}
                    />
                    {(item.status === "queued" || item.status === "uploading") && (
                      <span className="absolute inset-0 flex items-center justify-center bg-black/30">
                        <span className="h-4 w-4 animate-spin rounded-full border-2 border-paper-50/40 border-t-paper-50" />
                      </span>
                    )}
                    {item.status === "retrying" && (
                      <span className="absolute inset-0 flex items-center justify-center bg-black/40">
                        <span className="h-2 w-2 rounded-full bg-amber-400" />
                      </span>
                    )}
                    {item.status === "failed" && (
                      <span className="absolute inset-0 flex items-center justify-center bg-black/55">
                        {item.retryable ? (
                          <RotateCcw size={16} className="text-paper-50" aria-hidden="true" />
                        ) : (
                          <span className="font-grotesk text-[15px] font-bold text-red-300">!</span>
                        )}
                      </span>
                    )}
                  </button>
                ))}
            </div>
          )}
        </div>

        {/* ── Utility row: upload · prompt · flip ────────────────────── */}
        <div className="flex items-center gap-3 px-5 pt-4">
          <button
            type="button"
            onClick={openPicker}
            disabled={preview}
            aria-label={t("photos.upload_existing")}
            title={t("photos.upload_existing")}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-paper-50/10 text-paper-50 transition-colors active:bg-paper-50/20 disabled:opacity-40"
          >
            <ImagePlus size={20} aria-hidden="true" />
          </button>
          <div className="flex min-w-0 flex-1 justify-center">
            {promptText && (
              <span
                key={promptText}
                className="line-clamp-2 animate-fade-in text-balance text-center text-[13px] font-medium leading-snug text-paper-50/70"
              >
                {promptText}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              haptic("tap");
              setZoom(1);
              setFacing((f) => (f === "environment" ? "user" : "environment"));
            }}
            disabled={!live}
            aria-label={t("photos.flip_camera")}
            title={t("photos.flip_camera")}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-paper-50/10 text-paper-50 transition-[opacity,background-color] active:bg-paper-50/20 disabled:opacity-0"
          >
            <SwitchCamera size={20} aria-hidden="true" />
          </button>
        </div>

        {/* ── Controls: frame counter · shutter · last shot ──────────── */}
        <div className="grid grid-cols-3 items-center px-6 pb-[max(1.75rem,env(safe-area-inset-bottom))] pt-5">
          <div className="flex justify-start">
            <ExposureCounter
              value={
                max > 0 ? Math.max(0, max - (shotCount + pendingCount)) : shotCount + pendingCount
              }
              max={max}
            />
          </div>

          <div className="flex justify-center">
            <button
              type="button"
              disabled={preview || status === "starting"}
              onPointerDown={handleShutterPointerDown}
              onPointerUp={stopBurst}
              onPointerCancel={stopBurst}
              onPointerLeave={stopBurst}
              onClick={handleShutterClick}
              aria-label={t("photos.take_photo")}
              className="group flex h-[76px] w-[76px] touch-manipulation items-center justify-center rounded-full border-[3px] border-paper-50/80 transition-transform duration-150 ease-out active:scale-[0.92] disabled:opacity-50"
            >
              {/* Never a spinner here: a spinning shutter reads as "wait", and the
                camera never needs the guest to wait. Upload progress lives on
                the last-shot thumbnail beside it. */}
              <span className="h-[60px] w-[60px] rounded-full bg-paper-50 transition-transform duration-100 ease-out group-active:scale-90" />
            </button>
          </div>

          <div className="flex justify-end">
            {latestShot ? (
              <span
                key={latestShot.id}
                className="shot-pop relative h-12 w-12 overflow-hidden rounded-xl border border-paper-50/25"
              >
                <img
                  src={latestShot.previewUrl}
                  alt=""
                  aria-hidden="true"
                  className="h-full w-full object-cover"
                  style={{ filter: cssFilter }}
                />
                {(latestShot.status === "queued" || latestShot.status === "uploading") && (
                  <span className="absolute inset-0 flex items-center justify-center bg-black/30">
                    <span className="h-4 w-4 animate-spin rounded-full border-2 border-paper-50/40 border-t-paper-50" />
                  </span>
                )}
              </span>
            ) : (
              <span aria-hidden="true" className="h-12 w-12 rounded-xl border border-paper-50/15" />
            )}
          </div>
        </div>

        {/* Hidden file input — the upload-from-gallery route. */}
        <input
          ref={fileInputRef}
          type="file"
          disabled={preview}
          accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
          className="sr-only"
          onChange={handleFileChange}
        />
      </div>
    </div>
  );
}

// ─── countdown component ──────────────────────────────────────────────────────

function Countdown({ revealsAt, onRevealed }: { revealsAt: number; onRevealed: () => void }) {
  const [remaining, setRemaining] = useState(Math.max(0, revealsAt - Date.now()));

  useEffect(() => {
    if (remaining <= 0) {
      onRevealed();
      return;
    }
    const id = setInterval(() => {
      const r = Math.max(0, revealsAt - Date.now());
      setRemaining(r);
      if (r <= 0) onRevealed();
    }, 1000);
    return () => clearInterval(id);
  }, [revealsAt, onRevealed, remaining]);

  const h = Math.floor(remaining / 3_600_000);
  const m = Math.floor((remaining % 3_600_000) / 60_000);
  const s = Math.floor((remaining % 60_000) / 1000);

  return (
    <div className="font-grotesk text-[56px] font-bold leading-none tracking-[-0.03em] tabular-nums text-paper-50">
      {String(h).padStart(2, "0")}:{String(m).padStart(2, "0")}:{String(s).padStart(2, "0")}
    </div>
  );
}

// ─── gallery component ────────────────────────────────────────────────────────

function Gallery({ uploads, aesthetic }: { uploads: FilmUpload[]; aesthetic: FilmAesthetic }) {
  const { t, locale } = useT();
  const [open, setOpen] = useState<number | null>(null);
  const labelFor = (u: FilmUpload, index: number) =>
    t("media.gallery_photo_alt", {
      n: index + 1,
      name:
        u.source === "couple"
          ? t("photos.from_couple")
          : (u.guestName ?? t("media.film_anonymous")),
      date: new Date(u.uploadedAt).toLocaleDateString(intlLocale(locale)),
    });
  return (
    <>
      <div className="columns-2 gap-2 sm:columns-3">
        {uploads.map((u, index) => (
          <button
            key={u.id}
            type="button"
            onClick={() => setOpen(index)}
            className="relative mb-2 block w-full overflow-hidden rounded-2xl break-inside-avoid transition-transform active:scale-[0.98]"
          >
            <img
              src={u.fileUrl}
              alt={labelFor(u, index)}
              loading="lazy"
              className="w-full object-cover"
              style={{
                filter: filterStyle((u.filterApplied as FilmAesthetic | null) ?? aesthetic),
              }}
            />
            {u.source === "couple" && (
              <span className="absolute right-1.5 top-1.5 rounded-full bg-umber-600/90 px-2 py-0.5 font-grotesk text-[10px] font-semibold uppercase tracking-[0.08em] text-paper-50">
                {t("photos.from_couple")}
              </span>
            )}
            {u.guestName && (
              <span className="absolute bottom-1.5 left-1.5 rounded-full bg-black/55 px-2 py-0.5 font-grotesk text-[11px] font-medium text-white backdrop-blur-sm">
                {u.guestName}
              </span>
            )}
          </button>
        ))}
      </div>
      {open !== null && (
        <PhotoViewer
          uploads={uploads}
          index={open}
          aesthetic={aesthetic}
          labelFor={labelFor}
          onIndex={setOpen}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}

/** One photo, full screen. Swipe or arrow keys between them, Escape or the
 *  cross to leave, and a save that hands over the file itself. */
function PhotoViewer({
  uploads,
  index,
  aesthetic,
  labelFor,
  onIndex,
  onClose,
}: {
  uploads: FilmUpload[];
  index: number;
  aesthetic: FilmAesthetic;
  labelFor: (u: FilmUpload, index: number) => string;
  onIndex: (i: number) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const upload = uploads[index];
  const hasPrev = index > 0;
  const hasNext = index < uploads.length - 1;
  const swipeX = useRef<number | null>(null);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft" && hasPrev) onIndex(index - 1);
      else if (e.key === "ArrowRight" && hasNext) onIndex(index + 1);
    }
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [index, hasPrev, hasNext, onIndex, onClose]);

  if (!upload) return null;
  const navBtn =
    "absolute top-1/2 hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/50 text-paper-50 backdrop-blur-sm transition-colors hover:bg-black/70 sm:flex";
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={labelFor(upload, index)}
      className="fixed inset-0 z-50 flex flex-col bg-black"
      onTouchStart={(e) => {
        swipeX.current = e.touches[0]?.clientX ?? null;
      }}
      onTouchEnd={(e) => {
        const from = swipeX.current;
        const to = e.changedTouches[0]?.clientX;
        swipeX.current = null;
        if (from === null || to === undefined || Math.abs(to - from) < 50) return;
        if (to < from && hasNext) onIndex(index + 1);
        if (to > from && hasPrev) onIndex(index - 1);
      }}
    >
      <div className="flex items-center gap-3 px-4 pb-3 pt-[max(0.9rem,env(safe-area-inset-top))]">
        <span className="min-w-0 flex-1 truncate font-grotesk text-[14px] font-semibold text-paper-50/80">
          {upload.source === "couple" ? t("photos.from_couple") : (upload.guestName ?? "")}
        </span>
        <span className="font-grotesk text-[13px] tabular-nums text-paper-50/45">
          {index + 1} / {uploads.length}
        </span>
        <a
          href={upload.fileUrl}
          download
          aria-label={t("photos.viewer_save")}
          title={t("photos.viewer_save")}
          className="flex h-10 w-10 items-center justify-center rounded-full bg-paper-50/10 text-paper-50 transition-colors active:bg-paper-50/20"
        >
          <Download size={18} aria-hidden="true" />
        </a>
        <button
          type="button"
          onClick={onClose}
          aria-label={t("photos.viewer_close")}
          className="flex h-10 w-10 items-center justify-center rounded-full bg-paper-50/10 text-paper-50 transition-colors active:bg-paper-50/20"
        >
          <X size={20} aria-hidden="true" />
        </button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center px-2 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <img
          key={upload.id}
          src={upload.fileUrl}
          alt={labelFor(upload, index)}
          className="max-h-full max-w-full animate-fade-in rounded-xl object-contain"
          style={{
            filter: filterStyle((upload.filterApplied as FilmAesthetic | null) ?? aesthetic),
          }}
        />
        {hasPrev && (
          <button
            type="button"
            onClick={() => onIndex(index - 1)}
            aria-label={t("photos.viewer_prev")}
            className={`${navBtn} left-3`}
          >
            <ChevronLeft size={22} aria-hidden="true" />
          </button>
        )}
        {hasNext && (
          <button
            type="button"
            onClick={() => onIndex(index + 1)}
            aria-label={t("photos.viewer_next")}
            className={`${navBtn} right-3`}
          >
            <ChevronRight size={22} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}

// ─── demo reveal ──────────────────────────────────────────────────────────────
// The payoff of /camera/try: the visitor's own shots, filtered like a real
// reveal, and the one action that turns the demo into a film of their own.

function DemoDeveloped({
  album,
  files,
  onAgain,
}: {
  album: PhotoAlbumPublic;
  files: File[];
  onAgain: () => void;
}) {
  const { t } = useT();
  const [urls, setUrls] = useState<string[]>([]);
  useEffect(() => {
    const created = files.map((f) => URL.createObjectURL(f));
    setUrls(created);
    return () => {
      for (const u of created) URL.revokeObjectURL(u);
    };
  }, [files]);
  // The demo's shots were developed on capture, like every shot.
  const cssFilter = "none";
  return (
    <div className="min-h-dvh bg-ink-950 px-4 pb-[max(2rem,env(safe-area-inset-bottom))] pt-14 text-paper-50">
      <div className="mx-auto w-full max-w-md">
        <p className="mb-3 font-grotesk text-[11px] font-semibold uppercase tracking-[0.22em] text-paper-50/40">
          {album.displayName}
        </p>
        <SheetTitle>{t("photos.demo_developed_heading")}</SheetTitle>
        <SheetBody>{t("photos.demo_developed_sub")}</SheetBody>
        <div className="mt-8 grid grid-cols-3 gap-1.5">
          {urls.map((url, i) => (
            // Printed like contact-sheet frames: a cream rebate, a small
            // tilt that alternates, and a light leak on every other print.
            <div
              key={url}
              className={`relative overflow-hidden bg-paper-50 p-1.5 pb-5 shadow-md ${
                i % 3 === 0 ? "-rotate-1" : i % 3 === 1 ? "rotate-1" : "rotate-0"
              }`}
            >
              <img
                src={url}
                alt=""
                className="develop-in aspect-[3/4] w-full object-cover"
                style={{ filter: cssFilter, animationDelay: `${i * 90}ms` }}
              />
              {i % 2 === 0 && (
                <div
                  className={`demo-light-leak ${i % 4 === 0 ? "" : "demo-light-leak--corner-left"}`}
                  aria-hidden="true"
                />
              )}
            </div>
          ))}
        </div>
        <div className="mt-10 flex flex-col gap-3">
          <Link to="/signup" className={`${PRIMARY_BTN} text-center`}>
            {t("photos.demo_cta")}
          </Link>
          <button type="button" onClick={onAgain} className={GHOST_BTN}>
            {t("photos.demo_again")}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── main page ────────────────────────────────────────────────────────────────

export default function GuestPhotoPage({ demo = false }: { demo?: boolean }) {
  const { token: routeToken = "" } = useParams<{ token: string }>();
  // The demo never reaches the API, so its token only has to be non-empty.
  const token = demo ? "demo" : routeToken;
  const { t, locale } = useT();
  const [searchParams] = useSearchParams();
  const preview = searchParams.get("preview") === "1";
  const [state, setState] = useState<PageState>({ kind: "loading" });
  useOutboxDrain(
    token,
    !preview &&
      !demo &&
      (state.kind === "returning_welcome" ||
        state.kind === "developing" ||
        state.kind === "limit_reached")
      ? state.album
      : null,
  );
  const [nameInput, setNameInput] = useState("");
  const [emailInput, setEmailInput] = useState("");
  const [marketingOptIn, setMarketingOptIn] = useState(false);
  const [nameSubmitting, setNameSubmitting] = useState(false);
  const [nameFormError, setNameFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) {
      setState({ kind: "not_found" });
      return;
    }
    if (demo) {
      setState({
        kind: "viewfinder",
        album: demoAlbum(t("photos.demo_film_name")),
        guestName: null,
        shotCount: 0,
      });
      return;
    }
    if (preview) {
      photoAlbumApi
        .getPreview(token)
        .then(({ album }) => setState({ kind: "landing", album }))
        .catch(() => setState({ kind: "preview_unavailable" }));
      return;
    }

    const deviceId = getDeviceId(token);
    const storedName = getStoredName(token);
    const storedEmail = getStoredEmail(token);

    photoAlbumApi
      .registerDevice(token, deviceId, storedName, { email: storedEmail })
      .then(({ album, shotCount }) => {
        // The film is open until the couple closes it or its deadline passes,
        // and only then. The reveal date says when the photos come OUT, never
        // when shooting stops: a guest who took one shot and came back before
        // the reveal used to land on the "still developing" countdown, a
        // screen with no camera, hours before the deadline (reported with a
        // screenshot 2026-10-17). The countdown belongs to a CLOSED film.
        const closed =
          !album.isUploadEnabled || (album.eventEndsAt !== null && Date.now() >= album.eventEndsAt);
        if (closed) {
          const developing =
            album.revealAt !== null && Date.now() < album.revealAt && shotCount > 0;
          setState(developing ? { kind: "developing", album } : { kind: "disabled" });
          return;
        }
        if (album.shotsPerGuest !== null && shotCount >= album.shotsPerGuest) {
          setState({ kind: "limit_reached", album });
          return;
        }
        if (storedName === null) {
          setState({ kind: "landing", album });
        } else if (shotCount > 0) {
          // Returning guest who already shared at least one shot: warm welcome
          // back before dropping them into the live viewfinder.
          setState({ kind: "returning_welcome", album, guestName: storedName, shotCount });
        } else {
          setState({ kind: "viewfinder", album, guestName: storedName, shotCount });
        }
      })
      .catch((err: { status?: number; detail?: { code?: string } }) => {
        // 429 is either the per-IP register limit (a venue's whole wifi is one
        // IP) or the film's guest cap. Both are "not right now", not "gone".
        if (err?.status === 429) setState({ kind: "busy" });
        else if (err?.status === 403) setState({ kind: "disabled" });
        else setState({ kind: "not_found" });
      });
    // `t` stays out of the deps: a locale switch must not reset a demo roll.
  }, [demo, preview, token]);

  function handleOpenCamera() {
    if (state.kind !== "landing") return;
    setState({ kind: "name_capture", album: state.album });
  }

  async function handleNameSubmit(name: string, email: string, optIn: boolean) {
    if (state.kind !== "name_capture") return;
    const { album } = state;
    if (preview) {
      setState({ kind: "viewfinder", album, guestName: name, shotCount: 0 });
      return;
    }

    setNameFormError(null);
    if (!EMAIL_RE.test(email)) {
      setNameFormError(t("photos.email_invalid"));
      return;
    }

    // The initial anonymous registration only establishes capacity and film
    // availability. Persist the chosen name + email server-side before opening
    // the camera so attribution, merged sessions, and per-person quota all
    // agree — email is what tells two guests with the same first name apart.
    setNameSubmitting(true);
    try {
      const registered = await photoAlbumApi.registerDevice(token, getDeviceId(token), name, {
        email,
        marketingOptIn: optIn,
      });
      storeName(token, name);
      storeEmail(token, email);
      if (
        registered.album.shotsPerGuest !== null &&
        registered.shotCount >= registered.album.shotsPerGuest
      ) {
        setState({ kind: "limit_reached", album: registered.album });
      } else {
        setState({
          kind: "viewfinder",
          album: registered.album,
          guestName: name,
          shotCount: registered.shotCount,
        });
      }
    } catch (err: unknown) {
      const detail = (err as { detail?: unknown })?.detail;
      const code = (detail as { code?: string } | undefined)?.code;
      if (code === "invalid_email" || code === "email_required") {
        setNameFormError(t("photos.email_invalid"));
        return;
      }
      const status =
        err && typeof err === "object" && "status" in err
          ? (err as { status?: unknown }).status
          : undefined;
      setState({ kind: status === 403 ? "disabled" : "busy" });
    } finally {
      setNameSubmitting(false);
    }
  }

  function handleRevealed() {
    if (state.kind !== "developing") return;
    const { album } = state;
    photoAlbumApi
      .getPublicPhotos(token)
      .then((res) => {
        if (!res.locked) setState({ kind: "gallery", album, uploads: res.uploads });
      })
      .catch(() => {});
  }

  // ── render ────────────────────────────────────────────────────────────────

  if (state.kind === "loading") {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-ink-950">
        <span className="h-8 w-8 animate-spin rounded-full border-2 border-paper-50/20 border-t-paper-50/70" />
      </div>
    );
  }

  if (state.kind === "busy") {
    return (
      <FilmSheet>
        <SheetTitle>{t("photos.busy")}</SheetTitle>
        <SheetBody>{t("photos.busy_sub")}</SheetBody>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className={`${PRIMARY_BTN} mt-10`}
        >
          {t("photos.busy_retry")}
        </button>
      </FilmSheet>
    );
  }

  if (state.kind === "preview_unavailable") {
    return (
      <>
        <PreviewBanner />
        <FilmSheet>
          <SheetTitle>{t("photos.preview_unavailable")}</SheetTitle>
          <SheetBody>{t("photos.preview_unavailable_sub")}</SheetBody>
        </FilmSheet>
      </>
    );
  }

  if (state.kind === "landing") {
    return (
      <CameraPopup preview={preview}>
        <CameraBackdrop
          coverUrl={state.album.coverImageUrl ?? WEDDLY_LANDING_PHOTO}
          enabled={!preview}
        />
        <PopupCard label={t("photos.landing_heading")}>
          <SheetKicker album={state.album} className="mb-4" />
          <h1 className={POPUP_TITLE}>{t("photos.landing_heading")}</h1>
          {state.album.welcomeMessage && (
            <p className="mt-4 whitespace-pre-line text-[15px] leading-relaxed text-paper-50/80">
              {state.album.welcomeMessage}
            </p>
          )}
          <button type="button" onClick={handleOpenCamera} className={`${PRIMARY_BTN} mt-8`}>
            {t("photos.landing_cta")}
          </button>
          <p className="mt-4 text-[12px] text-paper-50/45">
            {t("photos.landing_reassure_no_app")} · {t("photos.landing_reassure_no_account")}
          </p>
        </PopupCard>
      </CameraPopup>
    );
  }

  if (state.kind === "not_found" || state.kind === "disabled") {
    const isClosed = state.kind === "disabled";
    return (
      <FilmSheet>
        <SheetTitle>{isClosed ? t("photos.uploads_disabled") : t("photos.not_found")}</SheetTitle>
        <SheetBody>
          {isClosed ? t("photos.uploads_disabled_sub") : t("photos.not_found_sub")}
        </SheetBody>
      </FilmSheet>
    );
  }

  if (state.kind === "name_capture") {
    const emailLooksValid = EMAIL_RE.test(emailInput.trim());
    const canSubmit = nameInput.trim().length > 0 && emailLooksValid;
    return (
      <CameraPopup preview={preview}>
        <CameraBackdrop coverUrl={state.album.coverImageUrl} enabled={!preview} />
        <PopupCard label={t("photos.name_heading")}>
          <h1 className={POPUP_TITLE}>{t("photos.name_heading")}</h1>
          <form
            className="mt-6"
            onSubmit={(e) => {
              e.preventDefault();
              const trimmed = nameInput.trim();
              const trimmedEmail = emailInput.trim();
              if (trimmed && trimmedEmail) handleNameSubmit(trimmed, trimmedEmail, marketingOptIn);
            }}
          >
            <input
              type="text"
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              placeholder={t("photos.name_placeholder")}
              aria-label={t("photos.name_placeholder")}
              autoComplete="name"
              autoCapitalize="words"
              enterKeyHint="next"
              autoFocus
              disabled={nameSubmitting}
              className={POPUP_INPUT}
            />
            <input
              type="email"
              inputMode="email"
              autoComplete="email"
              enterKeyHint="go"
              autoCapitalize="off"
              autoCorrect="off"
              value={emailInput}
              onChange={(e) => setEmailInput(e.target.value)}
              placeholder={t("photos.email_placeholder")}
              aria-label={t("photos.email_placeholder")}
              aria-describedby="film-email-hint"
              disabled={nameSubmitting}
              className={`${POPUP_INPUT} mt-2.5`}
            />
            <p id="film-email-hint" className="sr-only">
              {t("photos.email_hint")}
            </p>
            {nameFormError && (
              <p className="mt-2 text-[13px] font-medium text-red-300" role="alert">
                {nameFormError}
              </p>
            )}
            <button
              type="submit"
              disabled={!canSubmit || nameSubmitting}
              className={`${PRIMARY_BTN} mt-5`}
            >
              {nameSubmitting
                ? t("common.saving")
                : preview
                  ? t("photos.preview_continue")
                  : t("photos.name_continue")}
            </button>
            <label className="mt-4 flex cursor-pointer items-center justify-center gap-2 text-[12px] text-paper-50/45">
              <input
                type="checkbox"
                checked={marketingOptIn}
                onChange={(e) => setMarketingOptIn(e.target.checked)}
                disabled={nameSubmitting}
                className="h-4 w-4 shrink-0 rounded border-paper-50/30 bg-transparent accent-paper-50"
              />
              <span>
                {t("photos.marketing_opt_in_label")}{" "}
                <a
                  href="/privacy#guest-camera"
                  target="_blank"
                  rel="noreferrer"
                  className="underline decoration-paper-50/30 underline-offset-2"
                >
                  {t("photos.privacy_link")}
                </a>
              </span>
            </label>
          </form>
        </PopupCard>
      </CameraPopup>
    );
  }

  if (state.kind === "returning_welcome") {
    const { album, guestName, shotCount } = state;
    const sub =
      shotCount === 1
        ? t("photos.welcome_back_sub_one")
        : t("photos.welcome_back_sub_many").replace("{{n}}", String(shotCount));
    return (
      <>
        {preview && <PreviewBanner />}
        <FilmSheet>
          <SheetKicker album={album} />
          <SheetTitle>{t("photos.welcome_back_heading").replace("{{name}}", guestName)}</SheetTitle>
          <SheetBody>{sub}</SheetBody>
          <button
            type="button"
            onClick={() => setState({ kind: "viewfinder", album, guestName, shotCount })}
            className={`${PRIMARY_BTN} mt-10`}
          >
            {t("photos.welcome_back_cta")}
          </button>
        </FilmSheet>
      </>
    );
  }

  if (state.kind === "developing") {
    return (
      <FilmSheet>
        <SheetKicker album={state.album} />
        <SheetTitle>{t("photos.developing_heading")}</SheetTitle>
        <SheetBody>
          {t("photos.developing_sub")
            .replace("{{names}}", state.album.displayName)
            .replace(
              "{{date}}",
              state.album.revealAt ? formatRevealDate(state.album.revealAt, locale) : "",
            )}
        </SheetBody>
        {state.album.revealAt && (
          <div className="mt-10">
            <Countdown revealsAt={state.album.revealAt} onRevealed={handleRevealed} />
          </div>
        )}
      </FilmSheet>
    );
  }

  if (state.kind === "gallery") {
    const uploads = state.uploads;
    return (
      <div className="min-h-dvh bg-ink-950 px-4 pb-[max(2rem,env(safe-area-inset-bottom))] pt-12">
        <div className="mx-auto w-full max-w-2xl">
          <p className="mb-2 font-grotesk text-[11px] font-semibold uppercase tracking-[0.22em] text-paper-50/40">
            {state.album.displayName}
          </p>
          <h1 className="mb-6 font-grotesk text-[34px] font-bold leading-[1.08] tracking-[-0.02em] text-paper-50">
            {t("photos.gallery_count").replace("{{n}}", String(uploads.length))}
          </h1>
          <Gallery uploads={uploads} aesthetic={state.album.filmAesthetic} />
        </div>
      </div>
    );
  }

  if (state.kind === "limit_reached") {
    return (
      <FilmSheet>
        <SheetKicker album={state.album} />
        <span className="mx-auto mb-8 flex h-12 w-12 items-center justify-center rounded-full bg-sage-500">
          <Check size={26} className="text-paper-50" aria-hidden="true" />
        </span>
        <SheetTitle>{t("photos.limit_heading")}</SheetTitle>
        <SheetBody>
          {t("photos.limit_sub").replace("{{n}}", String(state.album.shotsPerGuest ?? ""))}
        </SheetBody>
        {/* The roll is spent, the guest is not: the one useful thing left is
            handing the camera to the next person at the table. */}
        <button
          type="button"
          onClick={() => shareFilmLink(state.album.displayName)}
          className={`${GHOST_BTN} mt-10 flex items-center justify-center gap-2`}
        >
          <Share2 size={18} aria-hidden="true" />
          {t("photos.sent_invite")}
        </button>
      </FilmSheet>
    );
  }

  if (state.kind === "demo_developed") {
    return (
      <DemoDeveloped
        album={state.album}
        files={state.files}
        onAgain={() =>
          setState({ kind: "viewfinder", album: state.album, guestName: null, shotCount: 0 })
        }
      />
    );
  }

  // viewfinder
  const { album, guestName, shotCount } = state;
  return (
    <Viewfinder
      album={album}
      guestName={guestName}
      shotCount={shotCount}
      token={token}
      preview={preview}
      demo={demo}
      onDemoDevelop={(files) => setState({ kind: "demo_developed", album, files })}
      onShotTaken={(count) =>
        setState((s) => (s.kind === "viewfinder" ? { ...s, shotCount: count } : s))
      }
      onLimitReached={() => setState({ kind: "limit_reached", album })}
    />
  );
}
