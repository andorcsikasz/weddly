import { parseIsoDate } from "@shared/planning_timeline";
import type {
  Couple,
  FilmAccessCheck,
  FilmAesthetic,
  FilmDevice,
  FilmUpload,
  PhotoAlbum,
} from "@shared/types";
import {
  FILM_FILTERS,
  FILM_TIER_CAPS,
  FILM_TIER_PRICE_EUR_CENTS,
  MAX_PHOTOGRAPHER_LINKS,
} from "@shared/types";
import { formatEurCents } from "@shared/film_pricing";
import {
  AlertTriangle,
  CalendarDays,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Copy,
  Download,
  ExternalLink,
  GalleryHorizontalEnd,
  Link2,
  Lock,
  Mail,
  MessageCircle,
  MessageSquare,
  Minus,
  Pencil,
  Plus,
  QrCode,
  Share2,
  Trash2,
  Ticket,
  Upload,
  Users,
  X,
} from "lucide-react";
import React, { type FormEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation } from "react-router-dom";
import {
  CameraHero,
  defaultFilmTitle,
  filmCoupleNames,
  isPlaceholderTitle,
} from "../components/CameraHero";
import { Dialog, Switch, useConfirm, useToast } from "../components/ui";
import { useModalShell } from "../components/ui/modal_shell";
import { coupleApi, filmCodeApi, photoAlbumApi } from "../lib/endpoints";
import { filmCodeErrorKey, normalizeFilmCode } from "../lib/film_codes";
import { intlLocale } from "../lib/format";
import { type Locale, useT } from "../lib/i18n";

// --- helpers ----------------------------------------------------------------

function isHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/** Pull the stable backend `detail.code` off a rejected API error, if present. */
function errDetailCode(err: unknown): string | undefined {
  if (err && typeof err === "object" && "detail" in err) {
    const detail = (err as { detail?: unknown }).detail;
    if (detail && typeof detail === "object" && "code" in detail) {
      const code = (detail as { code?: unknown }).code;
      if (typeof code === "string") return code;
    }
  }
  return undefined;
}

function formatDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}

// The app locale, not the device's — an HU couple on an en-US laptop was
// reading "13 Sept 2026" inside Hungarian sentences.
function formatRevealDate(ms: number, locale: Locale): string {
  return new Date(ms).toLocaleString(intlLocale(locale), {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function toDatetimeLocal(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Film times are on the quarter hour (00, 15, 30, 45). `step` limits the
 *  desktop picker; an iPhone's wheel ignores it, so the value is also snapped
 *  to the nearest quarter here. */
const QUARTER_HOUR_STEP = 15 * 60;
export function snapToQuarterHour(value: string): string {
  if (!value) return value;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  const quarter = 15 * 60_000;
  return toDatetimeLocal(Math.round(d.getTime() / quarter) * quarter);
}

function formatPreciseCountdown(ms: number): string {
  if (ms <= 0) return "0m";
  const d = Math.floor(ms / 86_400_000);
  const h = Math.floor((ms % 86_400_000) / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

// --- ambient film grain -----------------------------------------------------

function FilmGrain() {
  return (
    <div
      className="film-grain pointer-events-none fixed inset-[-200%] z-50 h-[400%] w-[400%] select-none"
      aria-hidden="true"
      style={{
        backgroundImage: `url("data:image/svg+xml,%3Csvg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='4' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C%2Fsvg%3E")`,
        backgroundSize: "160px",
        opacity: 0.022,
        mixBlendMode: "overlay" as React.CSSProperties["mixBlendMode"],
        animation: "analog-grain 0.4s steps(2) infinite",
      }}
    />
  );
}

// --- countdown --------------------------------------------------------------

function Countdown({ targetMs, label }: { targetMs: number; label: string }) {
  const [remaining, setRemaining] = useState(() => targetMs - Date.now());
  useEffect(() => {
    const id = setInterval(() => {
      const r = targetMs - Date.now();
      setRemaining(r);
      if (r <= 0) clearInterval(id);
    }, 1000);
    return () => clearInterval(id);
  }, [targetMs]);
  if (remaining <= 0) return null;
  return (
    <span className="tabular-nums">
      {label} {formatDuration(remaining)}
    </span>
  );
}

// --- share sheet ------------------------------------------------------------

function ShareSheet({
  open,
  names,
  url,
  onClose,
}: {
  open: boolean;
  names: string;
  url: string;
  onClose: () => void;
}) {
  const { t } = useT();
  const toast = useToast();
  const [copied, setCopied] = useState(false);

  const longMsg = t("media.share_message_long").replace("{{names}}", names).replace("{{url}}", url);
  const smsMsg = t("media.share_message_sms").replace("{{names}}", names).replace("{{url}}", url);
  const emailBody = t("media.share_email_body").replace("{{names}}", names).replace("{{url}}", url);

  const whatsappHref = `https://wa.me/?text=${encodeURIComponent(longMsg)}`;
  const smsHref = `sms:?&body=${encodeURIComponent(smsMsg)}`;
  const mailHref = `mailto:?subject=${encodeURIComponent(
    t("media.share_email_subject"),
  )}&body=${encodeURIComponent(emailBody)}`;

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(longMsg);
      setCopied(true);
      toast.success(t("media.share_copy_msg"));
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error(t("common.error_generic"));
    }
  }

  const channelClass =
    "group flex flex-col items-center gap-2 rounded-2xl border border-paper-200 dark:border-paper-50/10 px-3 py-4 text-center transition-colors hover:bg-paper-50";
  const circleClass =
    "flex h-12 w-12 items-center justify-center rounded-full bg-paper-100 dark:bg-umber-800 text-umber-900 dark:text-paper-100 transition-colors group-hover:bg-paper-200";
  const channelLabel = "text-xs font-medium text-umber-700 dark:text-paper-300";

  return (
    <Dialog
      open={open}
      title={t("media.share_sheet_title")}
      role="dialog"
      closeOnBackdrop
      onClose={onClose}
      footer={
        <button type="button" className="btn-ghost btn-sm ml-auto" onClick={onClose}>
          {t("a11y.close")}
        </button>
      }
    >
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <a href={whatsappHref} target="_blank" rel="noopener noreferrer" className={channelClass}>
          <span className={circleClass}>
            <MessageCircle size={20} aria-hidden="true" />
          </span>
          <span className={channelLabel}>{t("media.share_whatsapp")}</span>
        </a>
        <a href={smsHref} className={channelClass}>
          <span className={circleClass}>
            <MessageSquare size={20} aria-hidden="true" />
          </span>
          <span className={channelLabel}>{t("media.share_sms")}</span>
        </a>
        <a href={mailHref} className={channelClass}>
          <span className={circleClass}>
            <Mail size={20} aria-hidden="true" />
          </span>
          <span className={channelLabel}>{t("media.share_email")}</span>
        </a>
        <button type="button" onClick={handleCopy} className={channelClass}>
          <span className={circleClass}>
            {copied ? (
              <Check size={20} aria-hidden="true" />
            ) : (
              <Copy size={20} aria-hidden="true" />
            )}
          </span>
          <span className={channelLabel}>
            {copied ? t("media.share_copy_msg") : t("media.share_copy_link")}
          </span>
        </button>
      </div>
    </Dialog>
  );
}

// --- participant list (live-polling) ----------------------------------------

function ParticipantDashboard({
  albumToken,
  fallbackCount,
  onCountChange,
}: {
  albumToken: string;
  fallbackCount: number;
  onCountChange: (count: number) => void;
}) {
  const { t } = useT();
  const toast = useToast();
  const confirm = useConfirm();
  const [devices, setDevices] = useState<FilmDevice[]>([]);
  const [liveCount, setLiveCount] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(true);
  const [removingId, setRemovingId] = useState<string | null>(null);

  const refresh = useCallback(() => {
    return photoAlbumApi
      .listDevices()
      .then((r) => {
        setDevices(r.devices);
        setLiveCount(r.total);
        onCountChange(r.total);
      })
      .catch(() => {});
  }, [onCountChange]);

  useEffect(() => {
    let active = true;
    function poll() {
      photoAlbumApi
        .listDevices()
        .then((r) => {
          if (active) {
            setDevices(r.devices);
            setLiveCount(r.total);
            onCountChange(r.total);
          }
        })
        .catch(() => {});
    }
    poll();
    const id = setInterval(poll, 10_000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [albumToken, onCountChange]);

  async function handleRemove(device: FilmDevice) {
    if (removingId) return;
    const name = device.guestName ?? t("media.film_anonymous");
    const ok = await confirm({
      title: t("media.participant_remove_title"),
      body: t("media.participant_remove_body").replace("{{name}}", name),
      confirmLabel: t("media.participant_remove_confirm"),
      cancelLabel: t("common.cancel"),
      destructive: true,
    });
    if (!ok) return;
    setRemovingId(device.deviceId);
    try {
      await photoAlbumApi.removeDevice(device.deviceId);
      await refresh();
      toast.success(t("media.participant_removed"));
    } catch {
      toast.error(t("common.error_generic"));
    } finally {
      setRemovingId(null);
    }
  }

  const displayCount = liveCount ?? fallbackCount;

  return (
    <div>
      <button
        type="button"
        className="flex w-full items-center justify-between py-1 text-left"
        onClick={() => setExpanded((v) => !v)}
      >
        <span className="flex items-center gap-2 text-xs text-umber-500 dark:text-paper-500">
          <Users size={12} aria-hidden="true" />
          {t("media.film_participants_joined").replace("{{n}}", String(displayCount))}
        </span>
        <span className="text-xs text-umber-600 dark:text-paper-400">{expanded ? "▲" : "▼"}</span>
      </button>
      <Link
        to="/app/guests"
        className="mt-1 inline-flex text-xs font-medium text-umber-700 dark:text-paper-300 underline decoration-umber-300 underline-offset-2 hover:text-umber-900"
      >
        {t("media.film_full_guest_list_link")}
      </Link>
      {expanded && (
        <ul className="mt-1 space-y-1">
          {devices.length > 0 ? (
            devices.map((d) => (
              <li
                key={d.deviceId}
                className="group flex items-center justify-between gap-2 text-xs text-umber-500 dark:text-paper-500"
              >
                <span className="min-w-0 truncate">
                  {d.guestName ?? t("media.film_anonymous")}
                  {d.email && (
                    <span className="ml-1.5 text-umber-400" title={d.email}>
                      · {d.email}
                    </span>
                  )}
                </span>
                <span className="ml-auto shrink-0 tabular-nums text-umber-500 dark:text-paper-500">
                  {t("media.film_shots_short").replace("{{n}}", String(d.shotCount))}
                </span>
                <button
                  type="button"
                  onClick={() => handleRemove(d)}
                  disabled={removingId !== null}
                  aria-label={`${t("media.participant_remove_title")}: ${d.guestName ?? t("media.film_anonymous")}`}
                  title={`${t("media.participant_remove_title")}: ${d.guestName ?? t("media.film_anonymous")}`}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-umber-500 dark:text-paper-500 transition-colors hover:bg-paper-100 hover:text-umber-900 disabled:opacity-50"
                >
                  <Trash2 size={16} aria-hidden="true" />
                </button>
              </li>
            ))
          ) : (
            <li className="text-xs text-umber-500 dark:text-paper-500">
              {t("media.film_no_participants")}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

// --- the couple's own gallery -----------------------------------------------
//
// The whole point of the film is seeing what came out of it, and until now the
// couple had no way to. The host endpoint bypasses the reveal lock on purpose:
// the time capsule is sealed for guests, never for the two people it is about.

const GALLERY_PREVIEW = 12;

function shotFilter(upload: FilmUpload, fallback: FilmAesthetic): string {
  const applied = upload.filterApplied as FilmAesthetic | null;
  return FILM_FILTERS[applied ?? fallback] ?? "none";
}

function galleryDate(uploadedAt: number, locale: Locale): string {
  return new Date(uploadedAt).toLocaleDateString(intlLocale(locale), {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function Lightbox({
  uploads,
  index,
  aesthetic,
  deleting,
  onClose,
  onMove,
  onDelete,
}: {
  uploads: FilmUpload[];
  index: number;
  aesthetic: FilmAesthetic;
  deleting: boolean;
  onClose: () => void;
  onMove: (next: number) => void;
  onDelete: (upload: FilmUpload) => void;
}) {
  const { locale, t } = useT();
  const current = uploads[index];
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalShell(current !== undefined, onClose, dialogRef);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "ArrowRight") {
        e.preventDefault();
        onMove((index + 1) % uploads.length);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        onMove((index - 1 + uploads.length) % uploads.length);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [index, uploads.length, onMove]);

  if (!current) return null;

  const arrow =
    "flex h-11 w-11 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20";
  const contributor =
    current.source === "couple"
      ? t("media.gallery_from_you")
      : (current.guestName ?? t("media.film_anonymous"));
  const photoLabel = t("media.gallery_photo_alt", {
    n: index + 1,
    name: contributor,
    date: galleryDate(current.uploadedAt, locale),
  });

  return createPortal(
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={t("media.gallery_dialog_label")}
      tabIndex={-1}
      className="fixed inset-0 z-[60] flex flex-col bg-black/95 backdrop-blur-sm"
    >
      <div className="flex items-center gap-2 px-4 pb-2 pt-[max(1rem,env(safe-area-inset-top))]">
        <span className="flex-1 truncate font-grotesk text-[15px] font-bold text-white">
          {contributor}
        </span>
        <span className="shrink-0 font-grotesk text-[13px] font-medium tabular-nums text-white/45">
          {index + 1}/{uploads.length}
        </span>
        <a
          href={current.fileUrl}
          download
          aria-label={t("media.gallery_download")}
          title={t("media.gallery_download")}
          className={arrow}
        >
          <Download size={18} aria-hidden="true" />
        </a>
        <button
          type="button"
          onClick={() => onDelete(current)}
          disabled={deleting}
          aria-label={t("media.photo_delete")}
          title={t("media.photo_delete")}
          className={`${arrow} disabled:opacity-50`}
        >
          <Trash2 size={18} aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label={t("a11y.close")}
          title={t("a11y.close")}
          className={arrow}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      <div className="relative flex min-h-0 flex-1 items-center justify-center px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <img
          src={current.fileUrl}
          alt={photoLabel}
          className="max-h-full max-w-full rounded-2xl object-contain"
          style={{ filter: shotFilter(current, aesthetic) }}
        />
        {uploads.length > 1 && (
          <>
            <button
              type="button"
              onClick={() => onMove((index - 1 + uploads.length) % uploads.length)}
              aria-label={t("media.gallery_prev")}
              className={`${arrow} absolute left-3 top-1/2 -translate-y-1/2`}
            >
              <ChevronLeft size={20} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => onMove((index + 1) % uploads.length)}
              aria-label={t("media.gallery_next")}
              className={`${arrow} absolute right-3 top-1/2 -translate-y-1/2`}
            >
              <ChevronRight size={20} aria-hidden="true" />
            </button>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

export function FilmGallery({
  uploads,
  aesthetic,
  loading,
  onDeletePhoto,
}: {
  uploads: FilmUpload[];
  aesthetic: FilmAesthetic;
  loading: boolean;
  onDeletePhoto: (photoId: number) => Promise<void>;
}) {
  const { locale, t } = useT();
  const toast = useToast();
  const confirm = useConfirm();
  const [showAll, setShowAll] = useState(false);
  // The made pictures default to a collapsed accordion — the couple's album
  // is the payoff of the film, but the dashboard shouldn't start scrolled
  // past its own header every visit. Tapping the row opens it.
  const [collapsed, setCollapsed] = useState(true);
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const galleryId = useId();

  const visible = showAll ? uploads : uploads.slice(0, GALLERY_PREVIEW);

  async function handleDeletePhoto(upload: FilmUpload) {
    if (deletingId !== null) return;
    const ok = await confirm({
      title: t("media.photo_delete_title"),
      body: t("media.photo_delete_body"),
      confirmLabel: t("media.photo_delete_confirm"),
      cancelLabel: t("common.cancel"),
      destructive: true,
    });
    if (!ok) return;
    setDeletingId(upload.id);
    try {
      await onDeletePhoto(upload.id);
      toast.success(t("media.photo_deleted"));
      // `uploads` here is still the pre-deletion array (this closure predates
      // the parent's re-render), so its length minus one is the count after —
      // used to keep the lightbox index in bounds instead of pointing past
      // the end of the array the next render hands back.
      setOpenIndex((current) => {
        if (current === null) return current;
        const remaining = uploads.length - 1;
        if (remaining <= 0) return null;
        return current >= remaining ? remaining - 1 : current;
      });
    } catch {
      toast.error(t("common.error_generic"));
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="border-t border-paper-200 dark:border-paper-50/10 px-4 pb-4 pt-3">
      <button
        type="button"
        onClick={() => setCollapsed((v) => !v)}
        aria-expanded={!collapsed}
        aria-controls={galleryId}
        aria-label={collapsed ? t("media.gallery_show") : t("media.gallery_hide")}
        className="mb-2 flex w-full items-center justify-between gap-2 rounded-xl px-1 py-1 text-left transition-colors hover:bg-paper-50"
      >
        <span className="flex items-center gap-1.5">
          <ChevronRight
            size={14}
            aria-hidden="true"
            className={`shrink-0 text-umber-500 dark:text-paper-500 transition-transform ${collapsed ? "" : "rotate-90"}`}
          />
          <h3 className="text-[10px] font-semibold uppercase tracking-[0.22em] text-umber-600 dark:text-paper-400">
            {t("media.gallery_title")}
          </h3>
        </span>
        {uploads.length > 0 && (
          <span className="font-grotesk text-[13px] font-bold tabular-nums text-umber-900 dark:text-paper-100">
            {uploads.length}
          </span>
        )}
      </button>

      {!collapsed && (
        <div id={galleryId}>
          {loading ? (
            <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="aspect-square animate-pulse rounded-xl bg-paper-100 dark:bg-umber-800"
                />
              ))}
            </div>
          ) : uploads.length === 0 ? (
            <p className="px-1 py-3 text-[15px] font-medium text-umber-600 dark:text-paper-400">
              {t("media.gallery_empty")}
            </p>
          ) : (
            <>
              <ul className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
                {visible.map((u, i) => {
                  const contributor =
                    u.source === "couple"
                      ? t("media.gallery_from_you")
                      : (u.guestName ?? t("media.film_anonymous"));
                  const uploaded = galleryDate(u.uploadedAt, locale);
                  const photoLabel = t("media.gallery_photo_alt", {
                    n: i + 1,
                    name: contributor,
                    date: uploaded,
                  });
                  return (
                    <li key={u.id}>
                      <button
                        type="button"
                        onClick={() => setOpenIndex(i)}
                        aria-label={photoLabel}
                        className="group relative block aspect-square w-full overflow-hidden rounded-xl bg-paper-100 dark:bg-umber-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-umber-700 focus-visible:ring-offset-2"
                      >
                        <img
                          src={u.fileUrl}
                          alt={photoLabel}
                          loading="lazy"
                          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105 group-focus-visible:scale-105"
                          style={{ filter: shotFilter(u, aesthetic) }}
                        />
                        <span
                          aria-hidden="true"
                          className="absolute inset-x-0 bottom-0 translate-y-1 bg-gradient-to-t from-black/85 via-black/60 to-transparent px-2 pb-2 pt-7 text-left opacity-0 transition duration-200 group-hover:translate-y-0 group-hover:opacity-100 group-focus-visible:translate-y-0 group-focus-visible:opacity-100"
                        >
                          <span className="block truncate font-grotesk text-[11px] font-semibold text-white">
                            {contributor}
                          </span>
                          <span className="block truncate font-grotesk text-[10px] text-white/80">
                            {uploaded}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {uploads.length > GALLERY_PREVIEW && (
                <button
                  type="button"
                  onClick={() => setShowAll((currentValue) => !currentValue)}
                  aria-expanded={showAll}
                  className="mt-2 w-full rounded-2xl border border-paper-300 dark:border-paper-50/15 py-3 font-grotesk text-[14px] font-semibold text-umber-700 dark:text-paper-300 transition-colors hover:bg-paper-50"
                >
                  {showAll
                    ? t("media.gallery_show_less")
                    : t("media.gallery_show_all").replace("{{n}}", String(uploads.length))}
                </button>
              )}
            </>
          )}
        </div>
      )}

      {/* The full film, not the preview slice — `visible` is a prefix of
          `uploads`, so the tapped index carries over and the arrows can walk
          past the twelfth thumbnail instead of dead-ending there. */}
      {openIndex !== null && (
        <Lightbox
          uploads={uploads}
          index={openIndex}
          aesthetic={aesthetic}
          deleting={deletingId !== null}
          onClose={() => setOpenIndex(null)}
          onMove={setOpenIndex}
          onDelete={handleDeletePhoto}
        />
      )}
    </div>
  );
}

// --- film modal (create / edit) ---------------------------------------------

function FilmModal({
  open,
  album,
  couple,
  onClose,
  onSaved,
}: {
  open: boolean;
  album: PhotoAlbum | null;
  couple: Couple | null;
  onClose: () => void;
  onSaved: (album: PhotoAlbum) => void | Promise<void>;
}) {
  const { t } = useT();
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const [access, setAccess] = useState<FilmAccessCheck | null>(null);

  const isEdit = album !== null;

  const [title, setTitle] = useState(album?.title ?? "");
  const [shots, setShots] = useState<string>(
    album?.shotsPerGuest != null ? String(album.shotsPerGuest) : "27",
  );
  const [eventEndsAt, setEventEndsAt] = useState<string>(
    album?.eventEndsAt ? snapToQuarterHour(toDatetimeLocal(album.eventEndsAt)) : "",
  );
  const [revealAt, setRevealAt] = useState<string>(
    album?.revealAt ? snapToQuarterHour(toDatetimeLocal(album.revealAt)) : "",
  );
  const [promptsEnabled, setPromptsEnabled] = useState<boolean>(album?.promptsEnabled ?? true);
  const [welcome, setWelcome] = useState<string>(album?.welcomeMessage ?? "");

  useEffect(() => {
    if (!open) return;
    setTitle(album?.title ?? "");
    setShots(album?.shotsPerGuest != null ? String(album.shotsPerGuest) : "27");
    setRevealAt(album?.revealAt ? snapToQuarterHour(toDatetimeLocal(album.revealAt)) : "");
    setPromptsEnabled(album?.promptsEnabled ?? true);
    setWelcome(album?.welcomeMessage ?? "");
    if (!isEdit) {
      setTitle(defaultFilmTitle(couple));
      // LOCAL wall-clock times, or "10:00" is noon in Budapest and 04:00 in New York.
      // Uploads close at 10:00 the morning after, the film reveals at 12:00.
      const wd = couple?.wedding_date ? parseIsoDate(couple.wedding_date.slice(0, 10)) : null;
      const dayAfterAt = (hour: number): number | null => {
        if (!wd) return null;
        const d = new Date(wd);
        d.setDate(d.getDate() + 1);
        d.setHours(hour, 0, 0, 0);
        return d.getTime();
      };
      const endsMs = dayAfterAt(10);
      const revealMs = dayAfterAt(12);
      setEventEndsAt(endsMs ? toDatetimeLocal(endsMs) : "");
      setRevealAt(revealMs ? toDatetimeLocal(revealMs) : "");
    } else {
      setEventEndsAt(
        album?.eventEndsAt ? snapToQuarterHour(toDatetimeLocal(album.eventEndsAt)) : "",
      );
    }
    if (!isEdit) {
      photoAlbumApi
        .filmAccess()
        .then((r) => setAccess(r.access))
        .catch(() => setAccess(null));
    }
  }, [open]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const shotsNum = parseInt(shots, 10);
      const spg = Number.isFinite(shotsNum) && shotsNum > 0 ? shotsNum : null;
      const endsMs = eventEndsAt ? new Date(eventEndsAt).getTime() : null;
      const revealMs = revealAt ? new Date(revealAt).getTime() : null;

      if (isEdit) {
        const { album: updated } = await photoAlbumApi.update({
          title: title.trim() || null,
          shotsPerGuest: spg,
          promptsEnabled,
          welcomeMessage: welcome.trim() || null,
          ...(endsMs !== null ? { eventEndsAt: endsMs } : {}),
          ...(revealMs !== null ? { revealAt: revealMs } : {}),
        });
        await onSaved(updated);
      } else {
        const { album: created } = await photoAlbumApi.create({
          title: title.trim() || undefined,
          // One look for every film, baked in on the guest's phone.
          filmAesthetic: "analog",
          shotsPerGuest: spg,
          ...(endsMs !== null ? { eventEndsAt: endsMs } : {}),
          ...(revealMs !== null ? { revealAt: revealMs } : {}),
        });
        await onSaved(created);
      }
      onClose();
    } catch {
      toast.error(t("common.error_generic"));
    } finally {
      setSaving(false);
    }
  }

  const includedGuestCap = access?.free
    ? FILM_TIER_CAPS.paid
    : access?.audience === "standalone"
      ? 0
      : FILM_TIER_CAPS.free;
  const upgradePrice = formatEurCents(access?.priceEurCents ?? FILM_TIER_PRICE_EUR_CENTS.paid);

  const shotsNum = parseInt(shots, 10) || 0;
  const stepShots = (delta: number) =>
    setShots(String(Math.min(500, Math.max(1, (shotsNum || 27) + delta))));
  const tile =
    "rounded-2xl bg-paper-100 dark:bg-umber-800 px-4 py-3.5 text-center dark:bg-umber-700/60";
  const tileLabel =
    "block text-[11px] font-semibold uppercase tracking-[0.14em] text-umber-600 dark:text-paper-300";
  const stepBtn =
    "inline-flex h-9 w-9 items-center justify-center rounded-full bg-white dark:bg-umber-900 text-umber-900 dark:text-paper-100 shadow-sm transition-colors hover:bg-paper-200 disabled:opacity-40 dark:bg-umber-800 dark:text-paper-100 dark:hover:bg-umber-600";

  return (
    <Dialog
      open={open}
      title={isEdit ? t("media.film_settings_title") : t("media.create_modal_title")}
      titleClassName="text-xl text-center pl-9"
      role="dialog"
      closeOnBackdrop
      onClose={onClose}
      footer={
        <div className="flex w-full flex-col items-center gap-2.5">
          <button
            type="submit"
            form="film-modal-form"
            className="btn-primary w-full justify-center rounded-full py-3 text-base"
            disabled={saving}
          >
            {saving
              ? t("media.create_modal_creating")
              : isEdit
                ? t("common.save")
                : t("media.create_modal_submit")}
          </button>
          {!isEdit && (
            <span className="flex items-center gap-1 font-grotesk text-[13px] font-semibold text-sage-700 dark:text-sage-300">
              <Check size={13} aria-hidden="true" />
              {includedGuestCap} {t("media.film_stat_people")} · {t("media.film_price_free")}
            </span>
          )}
        </div>
      }
    >
      {/* Uber-shaped and centred on one axis: a filled name field, the looks as
          their own preview, then grey tiles that each answer one question. The
          close button is the cancel, so the footer carries a single action. */}
      <form id="film-modal-form" onSubmit={handleSubmit} className="space-y-5 pt-1">
        {isEdit && (
          <label className="block">
            <span className="mb-1.5 block px-1 text-xs font-semibold text-umber-600 dark:text-paper-300">
              {t("media.film_welcome_label")}
            </span>
            <textarea
              value={welcome}
              onChange={(e) => setWelcome(e.target.value)}
              maxLength={1000}
              rows={4}
              placeholder={t("media.film_welcome_placeholder")}
              className="input w-full resize-none rounded-2xl border-transparent bg-paper-100 px-4 py-3 text-base leading-relaxed dark:bg-umber-800"
            />
          </label>
        )}
        <div>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={200}
            placeholder={t("media.film_settings_name_placeholder")}
            aria-label={t("media.film_settings_name")}
            className="input w-full rounded-2xl border-transparent bg-paper-100 dark:bg-umber-800 px-4 py-4 text-center font-grotesk text-lg font-semibold dark:bg-umber-700/60"
          />
          {isPlaceholderTitle(title) && (
            <div className="mt-2 flex items-start justify-center gap-2.5 rounded-2xl bg-amber-50 px-3.5 py-2.5 dark:bg-amber-400/10">
              <AlertTriangle
                size={14}
                className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-400"
                aria-hidden="true"
              />
              <p className="text-xs leading-snug text-amber-800 dark:text-amber-200">
                {t("media.placeholder_warn_body").replace("{{title}}", title.trim())}
              </p>
            </div>
          )}
        </div>

        {/* `.input` carries the dark-theme colours AND `color-scheme: dark`, without
            which the native datetime picker glyph renders black on the dark sheet. */}
        <fieldset className="space-y-2">
          <legend className="sr-only">{t("media.film_settings_upload")}</legend>
          <div className="grid grid-cols-2 gap-2">
            <div className={tile}>
              <span className={tileLabel}>{t("media.film_settings_shots")}</span>
              <div className="mt-2 flex items-center justify-center gap-2">
                <button
                  type="button"
                  className={stepBtn}
                  onClick={() => stepShots(-1)}
                  disabled={shotsNum <= 1}
                  aria-label="-1"
                >
                  <Minus size={16} aria-hidden="true" />
                </button>
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={500}
                  value={shots}
                  onChange={(e) => setShots(e.target.value)}
                  aria-label={t("media.film_settings_shots")}
                  className="w-12 bg-transparent text-center font-grotesk text-2xl font-semibold tabular-nums text-umber-900 dark:text-paper-100 [appearance:textfield] focus:outline-none dark:text-paper-100 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                />
                <button
                  type="button"
                  className={stepBtn}
                  onClick={() => stepShots(1)}
                  disabled={shotsNum >= 500}
                  aria-label="+1"
                >
                  <Plus size={16} aria-hidden="true" />
                </button>
              </div>
              <span className="mt-1 block text-[11px] text-umber-600 dark:text-paper-300">
                / {t("media.film_per_person")}
              </span>
            </div>
            <div
              className={tile}
              title={t("media.film_settings_cap_hint", { n: FILM_TIER_CAPS.free })}
            >
              <span className={tileLabel}>{t("media.film_settings_cap")}</span>
              <span className="mt-2 block font-grotesk text-2xl font-semibold leading-9 tabular-nums text-umber-900 dark:text-paper-100">
                {album?.guestCap ?? includedGuestCap}
              </span>
              <span className="mt-1 block text-[11px] text-umber-600 dark:text-paper-300">
                {!isEdit && !access?.free
                  ? `${t("media.film_upgrade_cta")} · ${upgradePrice}`
                  : t("media.film_stat_people")}
              </span>
            </div>
          </div>
          <label className={`${tile} block`}>
            <span className={tileLabel}>{t("media.film_settings_ends")}</span>
            <input
              type="datetime-local"
              value={eventEndsAt}
              step={QUARTER_HOUR_STEP}
              onChange={(e) => setEventEndsAt(snapToQuarterHour(e.target.value))}
              className="input mx-auto mt-2 block w-full max-w-64 rounded-xl border-transparent px-3 text-center text-sm font-medium"
            />
          </label>
          <label className={`${tile} block`}>
            <span className={tileLabel}>{t("media.film_settings_reveal")}</span>
            <input
              type="datetime-local"
              value={revealAt}
              step={QUARTER_HOUR_STEP}
              onChange={(e) => setRevealAt(snapToQuarterHour(e.target.value))}
              className="input mx-auto mt-2 block w-full max-w-64 rounded-xl border-transparent px-3 text-center text-sm font-medium"
            />
          </label>
          {isEdit && (
            <div className={`${tile} flex flex-col items-center gap-2`}>
              <span className={tileLabel}>{t("media.film_settings_prompts")}</span>
              <span className="text-xs text-umber-600 dark:text-paper-300">
                {t("media.film_settings_prompts_hint")}
              </span>
              <Switch
                checked={promptsEnabled}
                onChange={setPromptsEnabled}
                label={t("media.film_settings_prompts")}
              />
            </div>
          )}
        </fieldset>
      </form>
    </Dialog>
  );
}

// --- page -------------------------------------------------------------------

export default function MediaPage() {
  const { t, locale } = useT();
  const toast = useToast();
  const confirm = useConfirm();
  const location = useLocation();

  const [couple, setCouple] = useState<Couple | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const photographerRowRef = useRef<HTMLDivElement | null>(null);
  const draftRef = useRef("");
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  const [album, setAlbum] = useState<PhotoAlbum | null>(null);
  const [filmAccess, setFilmAccess] = useState<FilmAccessCheck | null>(null);
  const [showFilmModal, setShowFilmModal] = useState(false);
  const [showTiers, setShowTiers] = useState(false);
  // A tryout code (from an admin's /camera/start?code=… link, or typed here).
  const [codeDialog, setCodeDialog] = useState<{ open: boolean; initial: string }>(() => {
    const fromLink = normalizeFilmCode(new URLSearchParams(location.search).get("code") ?? "");
    return { open: fromLink !== null, initial: fromLink ?? "" };
  });
  const [showShare, setShowShare] = useState(false);
  const [showParticipants, setShowParticipants] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [editingSlug, setEditingSlug] = useState(false);
  const [slugDraft, setSlugDraft] = useState("");
  const [slugError, setSlugError] = useState<string | null>(null);
  const [savingSlug, setSavingSlug] = useState(false);
  const [rotatingGuestLink, setRotatingGuestLink] = useState(false);
  const [emailingGuests, setEmailingGuests] = useState(false);
  const [togglingUpload, setTogglingUpload] = useState(false);
  const [reopenRequested, setReopenRequested] = useState(false);
  const [loading, setLoading] = useState(true);
  const [coupleUploading, setCoupleUploading] = useState(false);
  const [coupleUploadProgress, setCoupleUploadProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const coupleUploadRef = useRef<HTMLInputElement | null>(null);
  // The couple's own view of the film. The host endpoint bypasses the reveal
  // lock deliberately — the time capsule is sealed for guests, not for them.
  const [uploads, setUploads] = useState<FilmUpload[]>([]);
  const [uploadsLoading, setUploadsLoading] = useState(false);

  const handleParticipantCountChange = useCallback((participantCount: number) => {
    setAlbum((current) =>
      current && current.participantCount !== participantCount
        ? { ...current, participantCount }
        : current,
    );
  }, []);

  // Cross-module links land on the participant panel after the album-backed
  // section has rendered (it is not present during the initial loading pass).
  useEffect(() => {
    if (location.hash !== "#film-participants" || !album) return;
    if (!showParticipants) {
      setShowParticipants(true);
      return;
    }
    const frame = requestAnimationFrame(() => {
      const panel = document.getElementById("film-participants");
      panel?.scrollIntoView({ block: "start" });
      panel?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [location.hash, album, showParticipants]);

  const refreshUploads = useCallback(() => {
    return photoAlbumApi
      .listPhotos()
      .then((r) => setUploads(r.uploads))
      .catch(() => {})
      .finally(() => setUploadsLoading(false));
  }, []);

  const handleDeletePhoto = useCallback(async (photoId: number) => {
    await photoAlbumApi.deletePhoto(photoId);
    setUploads((prev) => prev.filter((u) => u.id !== photoId));
    photoAlbumApi
      .current()
      .then((r) => setAlbum(r.album))
      .catch(() => {});
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([coupleApi.current(), photoAlbumApi.current(), photoAlbumApi.filmAccess()])
      .then(([coupleRes, albumRes, accessRes]) => {
        if (cancelled) return;
        setCouple(coupleRes.couple);
        setAlbum(albumRes.album);
        setFilmAccess(accessRes.access);
        setLoading(false);
        if (albumRes.album) {
          setUploadsLoading(true);
          void refreshUploads();
        }
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [refreshUploads]);

  /** After a code opened the film: say so, and re-read what changed. */
  function handleCodeRedeemed(cap: number) {
    toast.success(t("camera.code_redeemed", { n: cap }));
    setShowTiers(false);
    setCodeDialog({ open: false, initial: "" });
    photoAlbumApi
      .current()
      .then((r) => setAlbum(r.album))
      .catch(() => {});
    photoAlbumApi
      .filmAccess()
      .then((r) => setFilmAccess(r.access))
      .catch(() => {});
  }

  // Arriving from /camera/start, which redeemed the code before landing here.
  useEffect(() => {
    const qs = new URLSearchParams(location.search);
    if (qs.get("code")) window.history.replaceState(null, "", location.pathname);
    if (qs.get("film") !== "code") return;
    const cap = Number(qs.get("cap"));
    if (Number.isInteger(cap) && cap > 0) toast.success(t("camera.code_redeemed", { n: cap }));
    window.history.replaceState(null, "", location.pathname);
  }, []);

  useEffect(() => {
    const qs = new URLSearchParams(location.search);
    if (qs.get("film") !== "activated") return;
    toast.success(t("media.film_activated"));
    photoAlbumApi
      .current()
      .then((r) => setAlbum(r.album))
      .catch(() => {});
    window.history.replaceState(null, "", location.pathname);
  }, []);

  function handleUpgradeFilm() {
    if (filmAccess?.checkoutEnabled === false) return;
    setShowTiers(true);
  }

  async function checkoutTier(cap: number) {
    try {
      const { url } = await photoAlbumApi.filmCheckout(cap);
      window.location.href = url;
    } catch {
      toast.error(t("common.error_generic"));
    }
  }

  async function handleCoupleUpload(files: FileList) {
    if (files.length === 0) return;
    const list = Array.from(files);
    setCoupleUploading(true);
    setCoupleUploadProgress({ done: 0, total: list.length });
    let done = 0;
    for (const file of list) {
      try {
        await photoAlbumApi.uploadAsCouple(file);
      } catch {
        // skip failed files, continue with the rest
      }
      done++;
      setCoupleUploadProgress({ done, total: list.length });
    }
    setCoupleUploading(false);
    setCoupleUploadProgress(null);
    photoAlbumApi
      .current()
      .then((r) => setAlbum(r.album))
      .catch(() => {});
    void refreshUploads();
  }

  const photographerUrls = couple?.media_links?.photographer ?? [];
  const uploadUrl = album ? `${window.location.origin}/photos/${album.uploadToken}` : null;
  // #17: prefer the prettier custom slug for display + copy/share; QR stays on the token.
  const guestLinkUrl =
    album && album.slug ? `${window.location.origin}/photos/${album.slug}` : uploadUrl;

  function openSlugEditor() {
    setSlugDraft(album?.slug ?? "");
    setSlugError(null);
    setEditingSlug((v) => !v);
  }

  function closeSlugEditor() {
    setEditingSlug(false);
    setSlugError(null);
  }

  async function saveSlug() {
    const value = slugDraft.trim();
    setSavingSlug(true);
    setSlugError(null);
    try {
      const { album: updated } = await photoAlbumApi.update({ slug: value || null });
      setAlbum(updated);
      setEditingSlug(false);
      toast.success(value ? t("media.slug_saved") : t("media.slug_cleared"));
    } catch (err) {
      const code = errDetailCode(err);
      if (code === "slug_taken") setSlugError(t("media.slug_taken"));
      else if (code === "slug_invalid") setSlugError(t("media.slug_invalid"));
      else setSlugError(t("common.error_generic"));
    } finally {
      setSavingSlug(false);
    }
  }

  async function rotateGuestLink() {
    if (rotatingGuestLink) return;
    const ok = await confirm({
      title: t("media.film_rotate_link"),
      body: t("media.film_rotate_link_body"),
      confirmLabel: t("media.film_rotate_link_confirm"),
      cancelLabel: t("common.cancel"),
      destructive: true,
    });
    if (!ok) return;
    setRotatingGuestLink(true);
    try {
      const { album: updated } = await photoAlbumApi.rotateGuestLink("ROTATE_GUEST_LINK");
      setAlbum(updated);
      closeSlugEditor();
      toast.success(t("media.film_rotate_link_done"));
    } catch {
      toast.error(t("common.error_generic"));
    } finally {
      setRotatingGuestLink(false);
    }
  }

  async function emailGuestsPhotos() {
    if (emailingGuests) return;
    const ok = await confirm({
      title: t("media.film_email_guests"),
      body: t("media.film_email_guests_body"),
      confirmLabel: t("media.film_email_guests_confirm"),
      cancelLabel: t("common.cancel"),
    });
    if (!ok) return;
    setEmailingGuests(true);
    try {
      const { sent } = await photoAlbumApi.emailGuestsPhotos();
      toast.success(
        sent > 0
          ? t("media.film_email_guests_done").replace("{{n}}", String(sent))
          : t("media.film_email_guests_none"),
      );
    } catch {
      toast.error(t("common.error_generic"));
    } finally {
      setEmailingGuests(false);
    }
  }
  const totalCapacity =
    album !== null && album.shotsPerGuest != null ? album.shotsPerGuest * album.guestCap : null;
  const nearGuestLimit = album !== null && album.participantCount >= album.guestCap - 2;
  const nearPhotoLimit =
    totalCapacity !== null && album !== null && album.photoCount >= Math.floor(totalCapacity * 0.8);
  // Tiers that still cost something: an upgrade is only offered while there is
  // a bigger film to buy (shared/film_pricing.ts).
  // `?.` on tiers too: a server from before the ladder answers without them.
  const buyableTiers = filmAccess?.tiers?.filter((tier) => tier.chargeCents > 0) ?? [];
  // A camera-only film starts closed (cap 0): nothing reaches guests until a
  // plan is paid, so that state always shows the notice.
  const filmUnpaid = album !== null && album.guestCap === 0;
  const needsUpgrade =
    album !== null && buyableTiers.length > 0 && (filmUnpaid || nearGuestLimit || nearPhotoLimit);
  const filmUpgradePrice = formatEurCents(buyableTiers[0]?.chargeCents ?? 0);

  // Open the "add a link" input (blank draft — each save appends a new gallery
  // link up to MAX_PHOTOGRAPHER_LINKS).
  function startEdit() {
    setEditing(true);
    setDraft("");
    setLinkError(null);
  }

  function cancelEdit() {
    setEditing(false);
    setLinkError(null);
  }

  /** Persist the given photographer-link array and reflect the canonical
   *  (server-normalised) result back into state. */
  async function savePhotographer(next: string[], successKey: string) {
    setSaving(true);
    setLinkError(null);
    try {
      const res = await coupleApi.update({ media_links: { photographer: next } });
      setCouple(res.couple);
      setEditing(false);
      toast.success(t(successKey));
    } catch (err) {
      setLinkError(err instanceof Error ? err.message : t("common.error_generic"));
    } finally {
      setSaving(false);
    }
  }

  // Append a pasted link to the gallery. Empty just closes the input; a
  // non-http value shows the inline error; at the cap the input is hidden so
  // this can't overflow.
  async function addPhotographerLink(rawValue: string) {
    const trimmed = rawValue.trim();
    if (!trimmed) {
      setEditing(false);
      setLinkError(null);
      return;
    }
    if (!isHttpUrl(trimmed)) {
      setLinkError(t("media.collect_invalid"));
      return;
    }
    if (photographerUrls.length >= MAX_PHOTOGRAPHER_LINKS) {
      setEditing(false);
      return;
    }
    await savePhotographer([...photographerUrls, trimmed], "media.collect_saved");
  }

  async function removePhotographerLink(url: string) {
    await savePhotographer(
      photographerUrls.filter((u) => u !== url),
      "media.collect_removed",
    );
  }

  useEffect(() => {
    if (!editing) return;
    function onPointerDown(e: MouseEvent) {
      const row = photographerRowRef.current;
      if (row && !row.contains(e.target as Node)) {
        addPhotographerLink(draftRef.current);
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [editing]);

  async function handleToggleUpload(next: boolean) {
    if (!next) {
      const ok = await confirm({
        title: t("media.early_close"),
        body: t("media.early_close_hint"),
        confirmLabel: t("media.early_close"),
        cancelLabel: t("common.cancel"),
        destructive: true,
      });
      if (!ok) return;
    }
    setTogglingUpload(true);
    try {
      const { album: updated } = await photoAlbumApi.update({ isUploadEnabled: next });
      setAlbum(updated);
      toast.success(next ? t("media.early_close_reopen") : t("media.early_close"));
    } catch {
      toast.error(t("common.error_generic"));
    } finally {
      setTogglingUpload(false);
    }
  }

  async function handleFilmSaved(updated: PhotoAlbum) {
    setAlbum(updated);
    if (!reopenRequested) return;

    // An expired film needs both a future deadline and the upload switch. Do
    // these as one user action so "Újranyitás" cannot leave a still-closed
    // film after the settings modal was saved.
    if (updated.eventEndsAt === null || updated.eventEndsAt <= Date.now()) {
      throw new Error("A future upload deadline is required to reopen the film");
    }
    if (!updated.isUploadEnabled) {
      const { album: reopened } = await photoAlbumApi.update({ isUploadEnabled: true });
      setAlbum(reopened);
    }
    setReopenRequested(false);
    toast.success(t("media.early_close_reopen"));
  }

  if (loading) return null;

  // Hero art is decorative (aria-hidden), so it always uses a preset template
  // frame, never the couple's own shots, which can be dim or unflattering.
  // The film hero's centre phone on /app/media uses the couple-facing cover
  // photo. /camera keeps its own strip (CameraHero's DEMO_STRIP is untouched).
  const coverPhoto = "/demo/media-cover.jpg";
  const filmExpired = album?.eventEndsAt != null && Date.now() >= album.eventEndsAt;
  const uploadsOpen = album?.isUploadEnabled === true && !filmExpired;

  // iOS-style settings rows
  type SettingsRow = {
    icon: React.ReactNode;
    label: string;
    value: string;
    editable?: boolean;
    dividerAfter?: boolean;
    onClick?: () => void;
    actionLabel?: string;
    hint?: string;
  };
  // Raising the guest cap is one tap from the row that shows it, not a banner
  // that only appears once the film is nearly full.
  const canRaiseCap =
    album !== null && buyableTiers.length > 0 && filmAccess?.checkoutEnabled !== false;
  const settingsRows: SettingsRow[] = album
    ? [
        {
          icon: <CalendarDays size={17} aria-hidden="true" />,
          label: t("media.film_settings_ends"),
          value: album.eventEndsAt
            ? formatRevealDate(album.eventEndsAt, locale)
            : t("media.film_not_set"),
        },
        {
          icon: <Clock3 size={17} aria-hidden="true" />,
          label: t("media.film_settings_reveal"),
          value: album.revealAt
            ? formatRevealDate(album.revealAt, locale)
            : t("media.film_settings_reveal_default"),
          dividerAfter: true,
        },
        {
          icon: <Users size={17} aria-hidden="true" />,
          label: t("media.film_settings_cap"),
          value: `${album.guestCap} ${t("media.film_per_person")}`,
          editable: false,
          ...(album.paidAt === null && album.guestCap <= FILM_TIER_CAPS.free
            ? { hint: t("media.film_settings_cap_hint", { n: FILM_TIER_CAPS.free }) }
            : {}),
          ...(canRaiseCap
            ? {
                onClick: () => void handleUpgradeFilm(),
                actionLabel: `${t("media.film_upgrade_cta")} · ${filmUpgradePrice}`,
              }
            : {}),
        },
        {
          icon: <GalleryHorizontalEnd size={17} aria-hidden="true" />,
          label: t("media.film_settings_shots"),
          value:
            album.shotsPerGuest != null
              ? `${album.shotsPerGuest} / ${t("media.film_per_person")}`
              : t("media.film_unlimited"),
        },
      ]
    : [];

  const countdownStr = album?.eventEndsAt
    ? formatPreciseCountdown(Math.max(0, album.eventEndsAt - Date.now()))
    : null;

  return (
    <div className="dark flex min-h-full flex-col bg-umber-950 font-grotesk text-paper-100">
      <FilmGrain />

      <CameraHero
        album={album}
        coupleName={filmCoupleNames(couple)}
        coverPhoto={coverPhoto}
        onCreate={() => setShowFilmModal(true)}
        onShare={() => setShowShare(true)}
        headingFont="space"
        accent="gold"
      />

      {/* ── Photographer gallery: its own card at the very top, apart from
          the guest film. The professional gallery is a link out, and it
          should not read as a section of the film. ── */}
      <div className="order-first mb-6 overflow-hidden rounded-3xl border border-paper-200 dark:border-paper-50/10 bg-white dark:bg-umber-900 shadow-soft">
        {/* ── Photographer row ──────────────────────────────────────── */}
        <div ref={photographerRowRef}>
          {/* Saved gallery links (up to MAX_PHOTOGRAPHER_LINKS). Each is a
              settings-style row: hostname as the confident title, the full URL
              muted beneath, open + remove as quiet round icon buttons. */}
          {photographerUrls.length > 0 && (
            <ul>
              {photographerUrls.map((url) => (
                <li key={url} className="flex items-center gap-4 px-5 py-3">
                  <Camera
                    size={17}
                    className="shrink-0 text-umber-500 dark:text-paper-500"
                    aria-hidden="true"
                  />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[15px] font-medium text-umber-900 dark:text-paper-100">
                      {url.replace(/^https?:\/\//, "").split("/")[0]}
                    </span>
                    <span className="flex items-center gap-1 text-[12px] text-umber-600 dark:text-paper-400">
                      <Link2 size={11} aria-hidden="true" className="shrink-0" />
                      <span className="truncate">{url.replace(/^https?:\/\//, "")}</span>
                    </span>
                  </span>
                  <a
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={t("media.photographer_open")}
                    title={t("media.photographer_open")}
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-umber-500 dark:text-paper-500 transition-colors hover:bg-paper-100 hover:text-umber-900"
                  >
                    <ExternalLink size={15} aria-hidden="true" />
                  </a>
                  <button
                    type="button"
                    onClick={() => removePhotographerLink(url)}
                    disabled={saving}
                    aria-label={t("media.collect_delete")}
                    title={t("media.collect_delete")}
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-umber-400 transition-colors hover:bg-paper-100 hover:text-red-500 disabled:opacity-50"
                  >
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}

          {/* Add-a-link input — solid dark Save for a confident primary. */}
          {editing && (
            <form
              className="px-5 pb-4 pt-1"
              onSubmit={(e) => {
                e.preventDefault();
                addPhotographerLink(draft);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  cancelEdit();
                }
              }}
              noValidate
            >
              <div className="flex items-center gap-2">
                <input
                  type="url"
                  className="flex-1 rounded-2xl border border-paper-300 dark:border-paper-50/15 bg-white dark:bg-umber-900 px-4 py-3 text-sm text-umber-900 dark:text-paper-100 placeholder-umber-400 outline-none transition-colors focus:border-umber-900"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onBlur={() => {
                    const value = draft.trim();
                    if (value && !isHttpUrl(value)) setLinkError(t("media.collect_invalid"));
                  }}
                  placeholder={t("media.collect_placeholder")}
                  aria-label={t("media.photographer_title")}
                  autoFocus
                />
                <button
                  type="submit"
                  disabled={saving}
                  className="shrink-0 rounded-2xl bg-umber-900 px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-umber-800 disabled:opacity-50"
                >
                  {saving ? t("common.saving") : t("common.save")}
                </button>
                <button
                  type="button"
                  onClick={cancelEdit}
                  disabled={saving}
                  className="shrink-0 px-2 text-sm text-umber-600 dark:text-paper-400 hover:text-umber-900"
                >
                  {t("common.cancel")}
                </button>
              </div>
              {linkError && (
                <p className="mt-1.5 text-xs text-red-400" role="alert">
                  {linkError}
                </p>
              )}
              <p className="mt-1.5 text-xs leading-snug text-umber-600 dark:text-paper-400">
                {t("media.gallery_link_note")}
              </p>
            </form>
          )}

          {/* One confident, full-width tap target. Empty state carries a solid
              icon chip + service examples as the subtitle; once a link exists it
              becomes a quiet dashed "add another" row. Hidden at the cap and
              while the input is open. */}
          {!editing && photographerUrls.length < MAX_PHOTOGRAPHER_LINKS && (
            <button
              type="button"
              onClick={startEdit}
              className="group flex w-full items-center gap-4 px-5 py-4 text-left transition-colors hover:bg-paper-50"
            >
              {photographerUrls.length === 0 ? (
                <>
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-umber-900 text-white transition-transform group-hover:scale-105">
                    <Camera size={18} aria-hidden="true" />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="text-[15px] font-semibold text-umber-900 dark:text-paper-100">
                      {t("media.photographer_cta")}
                    </span>
                    <span className="truncate text-[13px] text-umber-600 dark:text-paper-400">
                      {t("media.photographer_services")}
                    </span>
                  </span>
                </>
              ) : (
                <>
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-dashed border-umber-300 text-umber-500 dark:text-paper-500 transition-colors group-hover:border-umber-900 group-hover:text-umber-900">
                    <Plus size={18} aria-hidden="true" />
                  </span>
                  <span className="flex-1 text-[15px] font-medium text-umber-700 dark:text-paper-300 transition-colors group-hover:text-umber-900">
                    {t("media.photographer_add_another")}
                  </span>
                </>
              )}
              <ChevronRight
                size={18}
                aria-hidden="true"
                className="shrink-0 text-umber-300 transition-all group-hover:translate-x-0.5 group-hover:text-umber-500"
              />
            </button>
          )}
        </div>
      </div>

      {/* ── Wedding film dashboard — only once a film exists. Its own
          empty state would be redundant: the hero above already carries the
          "create your film" moment. ─────────────────────────────────── */}
      {album && (
        <div className="order-3 mt-4 overflow-hidden rounded-3xl border border-paper-200 dark:border-paper-50/10 bg-white dark:bg-umber-900 shadow-soft">
          <>
            <>
              {/* ── Stats row ─────────────────────────────────────────── */}
              <div className="grid grid-cols-3 border-b border-paper-200 dark:border-paper-50/10">
                <div className="flex flex-col items-center gap-1 py-5 text-center">
                  <span className="font-grotesk text-[28px] font-bold leading-none tabular-nums text-umber-900 dark:text-paper-100">
                    {album.photoCount.toLocaleString()}
                  </span>
                  <span className="text-[10px] font-semibold uppercase tracking-[0.2em] text-umber-600 dark:text-paper-400">
                    {t("media.film_stat_moments")}
                  </span>
                </div>
                <div className="flex flex-col items-center gap-1 border-x border-paper-200 dark:border-paper-50/10 py-5 text-center">
                  <span
                    className="flex min-h-7 items-center font-grotesk text-[28px] font-bold leading-none tabular-nums text-umber-900 dark:text-paper-100"
                    aria-label={filmExpired ? t("media.film_stat_closed") : undefined}
                  >
                    {filmExpired ? <Lock size={24} aria-hidden="true" /> : (countdownStr ?? "--")}
                  </span>
                  <span className="text-[10px] font-semibold uppercase tracking-[0.2em] text-umber-600 dark:text-paper-400">
                    {filmExpired ? t("media.film_stat_closed") : t("media.film_stat_left")}
                  </span>
                  {album.eventEndsAt && (
                    // Show the close date even once the window has closed, so
                    // the "Closed" stat's bare "-" has context (closed as of
                    // this date) instead of reading as a stat yet to populate.
                    <span className="mt-0.5 text-[11px] font-medium leading-tight text-umber-600 dark:text-paper-400">
                      {formatRevealDate(album.eventEndsAt, locale)}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setShowParticipants((v) => !v)}
                  aria-expanded={showParticipants}
                  aria-controls="film-participants"
                  className="flex flex-col items-center gap-1 py-5 text-center transition-colors hover:bg-paper-50"
                >
                  <span className="font-grotesk text-[28px] font-bold leading-none tabular-nums text-umber-900 dark:text-paper-100">
                    {album.participantCount}
                  </span>
                  <span className="flex items-center gap-0.5 text-[10px] font-semibold uppercase tracking-[0.2em] text-umber-600 dark:text-paper-400">
                    {t("media.film_stat_people")}
                    <ChevronRight
                      size={11}
                      aria-hidden="true"
                      className={`transition-transform ${showParticipants ? "rotate-90" : ""}`}
                    />
                  </span>
                </button>
              </div>
              {/* Inline participants list — expands when People is tapped */}
              {showParticipants && album && (
                <div
                  id="film-participants"
                  tabIndex={-1}
                  className="scroll-mt-24 border-b border-paper-200 dark:border-paper-50/10 px-4 py-3"
                >
                  <ParticipantDashboard
                    albumToken={album.uploadToken}
                    fallbackCount={album.participantCount}
                    onCountChange={handleParticipantCountChange}
                  />
                </div>
              )}

              {/* ── The film itself — sits right under the count it explains ── */}
              <FilmGallery
                uploads={uploads}
                aesthetic={album.filmAesthetic}
                loading={uploadsLoading}
                onDeletePhoto={handleDeletePhoto}
              />

              {/* ── Action toolbar ────────────────────────────────────── */}
              {uploadUrl && (
                <>
                  <div className="flex items-start justify-around gap-2 border-b border-paper-200 dark:border-paper-50/10 px-4 py-5">
                    <a
                      href={photoAlbumApi.qrUrl(album.uploadToken)}
                      download="guest-qr.png"
                      className="group flex flex-1 flex-col items-center gap-2"
                    >
                      <span className="flex h-14 w-14 items-center justify-center rounded-full bg-paper-100 dark:bg-umber-800 text-umber-900 dark:text-paper-100 transition-colors group-hover:bg-paper-200">
                        <QrCode size={22} aria-hidden="true" />
                      </span>
                      <span className="text-xs font-medium text-umber-700 dark:text-paper-300">
                        {t("media.film_save_qr")}
                      </span>
                    </a>
                    <button
                      type="button"
                      onClick={() => setShowShare(true)}
                      className="group flex flex-1 flex-col items-center gap-2"
                    >
                      <span className="flex h-14 w-14 items-center justify-center rounded-full bg-paper-100 dark:bg-umber-800 text-umber-900 dark:text-paper-100 transition-colors group-hover:bg-paper-200">
                        <Share2 size={22} aria-hidden="true" />
                      </span>
                      <span className="text-xs font-medium text-umber-700 dark:text-paper-300">
                        {t("media.film_share_btn")}
                      </span>
                    </button>
                    {/* Only once revealed — a link to a locked gallery would
                        greet the guest with "come back later" instead of
                        their own photos. */}
                    {(album.revealAt === null || Date.now() >= album.revealAt) &&
                      uploads.length > 0 && (
                        <button
                          type="button"
                          onClick={() => void emailGuestsPhotos()}
                          disabled={emailingGuests}
                          className="group flex flex-1 flex-col items-center gap-2 disabled:opacity-50"
                        >
                          <span className="flex h-14 w-14 items-center justify-center rounded-full bg-paper-100 dark:bg-umber-800 text-umber-900 dark:text-paper-100 transition-colors group-hover:bg-paper-200">
                            <Mail size={22} aria-hidden="true" />
                          </span>
                          <span className="text-xs font-medium text-umber-700 dark:text-paper-300">
                            {t("media.film_email_guests")}
                          </span>
                        </button>
                      )}
                  </div>
                  {/* Reveal explainer — the one paragraph worth keeping, since
                        "guests can't see any of this yet" is genuinely
                        surprising. Retires once the reveal has passed. */}
                  {(album.revealAt === null || Date.now() < album.revealAt) && (
                    <div className="mx-4 mb-2 mt-3 flex items-start gap-3 rounded-2xl border border-paper-200 dark:border-paper-50/10 bg-paper-50 dark:bg-umber-900/60 px-4 py-3">
                      <Lock
                        size={14}
                        className="mt-0.5 shrink-0 text-umber-500 dark:text-paper-500"
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <h3 className="text-sm font-semibold text-umber-900 dark:text-paper-100">
                          {t("media.reveal_explainer_title")}
                        </h3>
                        <p className="mt-0.5 text-xs leading-relaxed text-umber-500 dark:text-paper-500">
                          {album.revealAt
                            ? t("media.reveal_explainer_body").replace(
                                "{{date}}",
                                formatRevealDate(album.revealAt, locale),
                              )
                            : t("media.reveal_explainer_unset")}
                        </p>
                      </div>
                    </div>
                  )}
                </>
              )}

              {/* ── Expired alert ─────────────────────────────────────── */}
              {filmExpired && (
                <div className="mx-4 mb-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
                  <div className="flex items-start gap-3">
                    <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-amber-100">
                      <Lock size={13} className="text-amber-600" aria-hidden="true" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-amber-800">
                        {t("media.film_expired_alert")}
                      </p>
                      <p className="mt-0.5 text-xs text-amber-700">
                        {t("media.film_expired_body")}
                      </p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => setShowFilmModal(true)}
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-white dark:bg-umber-900 px-2.5 py-1 text-xs font-medium text-amber-800 transition-colors hover:bg-amber-100"
                        >
                          <CalendarDays size={11} aria-hidden="true" />
                          {t("media.film_expired_action")}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* ── Couple upload ─────────────────────────────────────── */}
              {uploadUrl && (
                <div className="px-4 pb-4">
                  <button
                    type="button"
                    disabled={coupleUploading}
                    onClick={() => coupleUploadRef.current?.click()}
                    className="flex w-full items-center justify-center gap-2.5 rounded-2xl bg-umber-900 py-4 text-base font-semibold text-paper-50 transition-colors hover:bg-umber-800 disabled:opacity-60"
                  >
                    <Upload size={18} aria-hidden="true" />
                    {coupleUploadProgress
                      ? t("media.film_uploading")
                          .replace("{{done}}", String(coupleUploadProgress.done))
                          .replace("{{total}}", String(coupleUploadProgress.total))
                      : t("media.film_add_own_photos")}
                  </button>
                  <input
                    ref={coupleUploadRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files) void handleCoupleUpload(e.target.files);
                      e.target.value = "";
                    }}
                  />
                </div>
              )}

              {/* ── Upgrade notice ────────────────────────────────────── */}
              {needsUpgrade && (
                <div className="mx-4 mb-4 flex items-center gap-3 rounded-2xl bg-amber-50 px-4 py-3">
                  <AlertTriangle size={16} className="shrink-0 text-amber-600" aria-hidden />
                  <p className="min-w-0 flex-1 text-[13px] font-medium leading-snug text-amber-800">
                    {filmUnpaid
                      ? filmAccess?.checkoutEnabled === false
                        ? t("media.film_checkout_soon")
                        : t("media.film_unpaid_body")
                      : t("media.film_upgrade_body").replace("{{cap}}", String(album.guestCap))}
                  </p>
                  {/* While card payments are off this is the only way in, so
                      it stays live even when the plan button is not. */}
                  <button
                    type="button"
                    onClick={() => setCodeDialog({ open: true, initial: "" })}
                    className="shrink-0 rounded-xl px-2 py-2 text-[13px] font-semibold text-amber-800 underline-offset-4 hover:underline"
                  >
                    {t("camera.code_toggle")}
                  </button>
                  <button
                    type="button"
                    onClick={handleUpgradeFilm}
                    disabled={filmAccess?.checkoutEnabled === false}
                    className="shrink-0 rounded-xl bg-amber-800 px-3.5 py-2 font-grotesk text-[13px] font-semibold text-white transition-colors hover:bg-amber-900"
                  >
                    {filmAccess?.checkoutEnabled === false
                      ? t("media.film_upgrade_unavailable")
                      : `${t("media.film_upgrade_cta")} · ${filmUpgradePrice}`}
                  </button>
                </div>
              )}

              {/* ── Settings list (Uber-style rows) ───────────────────── */}
              {/* Collapsed by default: the numbers are set once at creation and
                  rarely revisited, so they should not push the guest link down. */}
              <div className="border-t border-paper-200 dark:border-paper-50/10">
                <div className="flex items-center justify-between py-1 pl-5 pr-5">
                  <button
                    type="button"
                    onClick={() => setShowSettings((v) => !v)}
                    aria-expanded={showSettings}
                    aria-controls="film-settings"
                    className="flex min-h-11 flex-1 items-center gap-1 text-left text-[10px] font-semibold uppercase tracking-[0.22em] text-umber-600 dark:text-paper-400 transition-colors hover:text-umber-900"
                  >
                    {t("media.film_settings_title")}
                    <ChevronRight
                      size={12}
                      aria-hidden="true"
                      className={`transition-transform ${showSettings ? "rotate-90" : ""}`}
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowFilmModal(true)}
                    aria-label={t("media.film_settings_title")}
                    className="flex h-11 w-11 items-center justify-center rounded-full text-umber-600 dark:text-paper-400 transition-colors hover:bg-paper-100 hover:text-umber-900"
                  >
                    <Pencil size={13} aria-hidden="true" />
                  </button>
                </div>
                {showSettings && (
                  <div id="film-settings">
                    <div className="divide-y divide-paper-200 border-t border-paper-200 dark:border-paper-50/10">
                      {settingsRows.map((row) => {
                        const editable = row.editable !== false || row.onClick !== undefined;
                        const inner = (
                          <>
                            <span className="shrink-0 text-umber-500 dark:text-paper-500">
                              {row.icon}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block text-sm font-medium text-umber-900 dark:text-paper-100">
                                {row.label}
                              </span>
                              {row.hint && (
                                <span className="block text-xs leading-snug text-umber-600 dark:text-paper-400">
                                  {row.hint}
                                </span>
                              )}
                            </span>
                            <span className="shrink truncate text-right text-sm text-umber-500 dark:text-paper-500">
                              {row.value}
                            </span>
                            {row.actionLabel && (
                              <span className="shrink-0 rounded-full bg-umber-900 px-3 py-1 text-xs font-semibold text-paper-50 transition-colors group-hover:bg-umber-800">
                                {row.actionLabel}
                              </span>
                            )}
                          </>
                        );
                        return editable ? (
                          <button
                            key={row.label}
                            type="button"
                            onClick={row.onClick ?? (() => setShowFilmModal(true))}
                            className="group flex w-full items-center gap-3 px-5 py-3.5 text-left transition-colors hover:bg-paper-50"
                          >
                            {inner}
                          </button>
                        ) : (
                          <div
                            key={row.label}
                            className="flex cursor-default items-center gap-3 px-5 py-3.5"
                          >
                            {inner}
                          </div>
                        );
                      })}
                    </div>
                    {/* Early-close upload toggle */}
                    <div className="flex items-start justify-between gap-3 border-t border-paper-200 dark:border-paper-50/10 px-5 py-3.5">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-umber-900 dark:text-paper-100">
                          {uploadsOpen ? t("media.early_close") : t("media.early_close_reopen")}
                        </p>
                        {uploadsOpen && (
                          <p className="mt-0.5 text-xs leading-snug text-umber-500 dark:text-paper-500">
                            {t("media.early_close_hint")}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        disabled={togglingUpload}
                        onClick={() => {
                          if (uploadsOpen) {
                            void handleToggleUpload(false);
                          } else if (filmExpired) {
                            setReopenRequested(true);
                            setShowFilmModal(true);
                          } else {
                            void handleToggleUpload(true);
                          }
                        }}
                        className={`shrink-0 rounded-xl px-4 py-2 text-xs font-semibold transition-colors disabled:opacity-60 ${
                          uploadsOpen
                            ? "border border-paper-300 dark:border-paper-50/15 text-umber-700 dark:text-paper-300 hover:bg-paper-100"
                            : "bg-umber-900 text-paper-50 hover:bg-umber-800"
                        }`}
                      >
                        {uploadsOpen ? t("media.early_close") : t("media.early_close_reopen")}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* ── Guest link ────────────────────────────────────────── */}
              {uploadUrl && guestLinkUrl && (
                <div className="border-t border-paper-200 dark:border-paper-50/10 px-5 py-4">
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <h3 className="text-[10px] font-semibold uppercase tracking-[0.22em] text-umber-600 dark:text-paper-400">
                      {t("media.film_guest_link")}
                    </h3>
                    <button
                      type="button"
                      onClick={openSlugEditor}
                      disabled={rotatingGuestLink}
                      className="flex items-center gap-1 text-[11px] font-medium text-umber-500 dark:text-paper-500 transition-colors hover:text-umber-900 disabled:opacity-50"
                    >
                      <Pencil size={11} aria-hidden="true" />
                      {t("media.slug_label")}
                    </button>
                  </div>
                  <div className="flex items-center gap-2 rounded-2xl bg-paper-100 dark:bg-umber-800 py-1.5 pl-4 pr-1.5">
                    <span className="min-w-0 flex-1 break-all font-mono text-xs leading-relaxed text-umber-600 dark:text-paper-400 sm:truncate sm:text-sm">
                      {guestLinkUrl.replace(/^https?:\/\//, "")}
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(guestLinkUrl);
                          setLinkCopied(true);
                          toast.success(t("media.from_guests_copied"));
                          setTimeout(() => setLinkCopied(false), 2000);
                        } catch {
                          toast.error(t("common.error_generic"));
                        }
                      }}
                      className="min-h-11 shrink-0 rounded-xl bg-umber-900 px-4 py-2 text-xs font-semibold text-paper-50 transition-colors hover:bg-umber-800"
                    >
                      {linkCopied ? t("media.from_guests_copied") : t("media.film_copy")}
                    </button>
                  </div>
                  <div className="mt-1 flex justify-end">
                    <button
                      type="button"
                      onClick={() => void rotateGuestLink()}
                      disabled={rotatingGuestLink}
                      className="min-h-11 rounded-xl px-3 text-xs font-semibold text-red-600 transition-colors hover:bg-red-50 hover:text-red-700 disabled:opacity-50"
                    >
                      {rotatingGuestLink ? t("common.saving") : t("media.film_rotate_link")}
                    </button>
                  </div>
                  {editingSlug && (
                    <form
                      className="mt-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void saveSlug();
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.preventDefault();
                          closeSlugEditor();
                        }
                      }}
                      noValidate
                    >
                      <div className="flex items-center gap-2 rounded-2xl border border-paper-300 dark:border-paper-50/15 bg-white dark:bg-umber-900 py-1.5 pl-3 pr-1.5">
                        <span className="shrink-0 font-mono text-xs text-umber-600 dark:text-paper-400">
                          …/photos/
                        </span>
                        <input
                          type="text"
                          value={slugDraft}
                          onChange={(e) => setSlugDraft(e.target.value)}
                          placeholder={t("media.slug_placeholder")}
                          aria-label={t("media.slug_label")}
                          className="min-w-0 flex-1 bg-transparent font-mono text-sm text-umber-900 dark:text-paper-100 placeholder-umber-400 outline-none"
                          autoFocus
                        />
                        <button
                          type="submit"
                          disabled={savingSlug}
                          className="shrink-0 rounded-xl bg-umber-900 px-3 py-1.5 text-xs font-semibold text-paper-50 transition-colors hover:bg-umber-800 disabled:opacity-50"
                        >
                          {savingSlug ? t("common.saving") : t("common.save")}
                        </button>
                        <button
                          type="button"
                          onClick={closeSlugEditor}
                          disabled={savingSlug}
                          className="shrink-0 rounded-xl px-3 py-1.5 text-xs font-semibold text-umber-700 dark:text-paper-300 transition-colors hover:bg-paper-100 disabled:opacity-50"
                        >
                          {t("common.cancel")}
                        </button>
                      </div>
                      <p className="mt-1 text-[11px] leading-snug text-umber-600 dark:text-paper-400">
                        {t("media.slug_hint")}
                      </p>
                      {slugError && (
                        <p className="mt-1 text-xs text-red-400" role="alert">
                          {slugError}
                        </p>
                      )}
                    </form>
                  )}
                </div>
              )}
            </>
          </>
        </div>
      )}

      {/* ── Modals ──────────────────────────────────────────────────── */}
      <FilmModal
        open={showFilmModal}
        album={album}
        couple={couple}
        onClose={() => {
          setShowFilmModal(false);
          setReopenRequested(false);
        }}
        onSaved={handleFilmSaved}
      />
      <FilmTierDialog
        open={showTiers}
        tiers={buyableTiers}
        onPick={(cap) => void checkoutTier(cap)}
        onClose={() => setShowTiers(false)}
        onHaveCode={() => {
          setShowTiers(false);
          setCodeDialog({ open: true, initial: "" });
        }}
      />
      <FilmCodeDialog
        open={codeDialog.open}
        initial={codeDialog.initial}
        onRedeemed={handleCodeRedeemed}
        onClose={() => setCodeDialog({ open: false, initial: "" })}
      />
      {album && guestLinkUrl && (
        <ShareSheet
          open={showShare}
          names={couple?.display_name ?? ""}
          url={guestLinkUrl}
          onClose={() => setShowShare(false)}
        />
      )}
    </div>
  );
}

/** Pick a bigger film. Each row is a tier still above the film's cap, priced
 *  at what it costs NOW (earlier payments credited), straight to Stripe. */
function FilmTierDialog({
  open,
  tiers,
  onPick,
  onClose,
  onHaveCode,
}: {
  open: boolean;
  tiers: FilmAccessCheck["tiers"];
  onPick: (cap: number) => void;
  onClose: () => void;
  onHaveCode: () => void;
}) {
  const { t } = useT();
  const [busy, setBusy] = useState<number | null>(null);
  return (
    <Dialog open={open} title={t("media.film_tiers_title")} onClose={onClose} role="dialog">
      <ul className="mt-2 space-y-2">
        {tiers.map((tier) => (
          <li key={tier.cap}>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => {
                setBusy(tier.cap);
                onPick(tier.cap);
              }}
              className="flex min-h-14 w-full items-center justify-between gap-4 rounded-2xl border border-paper-300 dark:border-paper-50/15 px-4 py-3 text-left transition-colors hover:border-umber-700 disabled:opacity-60 dark:border-umber-700 dark:hover:border-paper-300"
            >
              <span className="text-sm font-semibold">
                {t("media.film_tier_label", { n: tier.cap })}
              </span>
              <span className="font-semibold tabular-nums">
                {busy === tier.cap ? "…" : formatEurCents(tier.chargeCents)}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={onHaveCode}
        className="mt-4 flex min-h-11 w-full items-center justify-center gap-1.5 text-sm font-medium text-umber-700 dark:text-paper-300 underline-offset-4 hover:underline dark:text-paper-300"
      >
        <Ticket size={15} strokeWidth={1.5} aria-hidden="true" />
        {t("camera.code_toggle")}
      </button>
    </Dialog>
  );
}

/** Redeem a tryout code on this film. Checks and spends in one step: the
 *  server refuses a code that would not raise the cap, so nothing is wasted. */
function FilmCodeDialog({
  open,
  initial,
  onRedeemed,
  onClose,
}: {
  open: boolean;
  initial: string;
  onRedeemed: (cap: number) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setValue(initial);
      setError(null);
    }
  }, [open, initial]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const code = normalizeFilmCode(value);
    if (!code) {
      setError(t("camera.code_error_invalid_code"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { cap } = await filmCodeApi.redeem(code);
      onRedeemed(cap);
    } catch (err) {
      setError(t(filmCodeErrorKey(err)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} title={t("camera.code_dialog_title")} onClose={onClose} role="dialog">
      <form onSubmit={submit} className="mt-2">
        <input
          value={value}
          onChange={(e) => {
            setValue(e.target.value.toUpperCase());
            setError(null);
          }}
          placeholder={t("camera.code_placeholder")}
          aria-label={t("camera.code_placeholder")}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          autoFocus
          className="input font-mono uppercase tracking-wide"
        />
        {error && (
          <p className="mt-1.5 text-sm text-amber-700 dark:text-amber-300" role="alert">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={busy || value.trim() === ""}
          className="mt-4 flex min-h-12 w-full items-center justify-center rounded-2xl bg-umber-900 px-5 text-base font-semibold text-paper-50 transition-colors hover:bg-umber-800 disabled:opacity-50"
        >
          {busy ? "…" : t("camera.code_apply")}
        </button>
      </form>
    </Dialog>
  );
}
