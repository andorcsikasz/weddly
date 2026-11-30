// First-run setup for the guest page (/app/guest-page). A couple whose site is
// still a draft is walked through three short steps instead of landing on a
// blank editor: the date and venue (both optional), one look from the Sample
// Table, then a review that creates the page as published or as a draft.
//
// "Partial" is deliberate. A look is one tap that sets palette, type, layout
// and the pack's cover photo, so the couple never has to configure the page
// piece by piece; whatever they leave blank keeps its current value and the
// editor stays the place to change anything afterwards.

import {
  applyStylePreset,
  type CoupleDesign,
  curatedPhotoUrl,
  getStylePreset,
  type StylePresetSlug,
} from "@shared/design";
import type { Couple } from "@shared/types";
import { ArrowLeft, ArrowRight, Loader2 } from "lucide-react";
import { type CSSProperties, useState } from "react";
import { ApiError } from "../lib/api";
import { coupleApi } from "../lib/endpoints";
import { useT } from "../lib/i18n";
import { SampleTable } from "./design/SampleTable";

const SETUP_DONE_PREFIX = "weddly.guestSiteSetup.v1.";

/** Once the couple has finished or skipped the setup on this device, the
 *  wizard stays out of the way. Per-device on purpose: it is a one-off
 *  welcome, not a nudge, and a nudge is the case that needs the server. */
export function isGuestSiteSetupDone(coupleId: number): boolean {
  try {
    return localStorage.getItem(`${SETUP_DONE_PREFIX}${coupleId}`) === "1";
  } catch {
    return false;
  }
}

export function markGuestSiteSetupDone(coupleId: number): void {
  try {
    localStorage.setItem(`${SETUP_DONE_PREFIX}${coupleId}`, "1");
  } catch {
    /* storage unavailable: the wizard simply shows again next visit */
  }
}

export type GuestSiteSetupBody = Parameters<typeof coupleApi.update>[0];

/** The one PATCH the wizard sends. A field the couple left blank is omitted
 *  rather than blanked, so an empty step can never wipe a date or venue that
 *  was already there. */
export function buildGuestSiteSetupBody(input: {
  couple: Pick<Couple, "wedding_date" | "venue_name" | "venue_city" | "design">;
  style: StylePresetSlug | null;
  weddingDate: string;
  venueName: string;
  venueCity: string;
  publish: boolean;
}): GuestSiteSetupBody {
  const body: GuestSiteSetupBody = { is_public: input.publish };
  const date = input.weddingDate.trim();
  if (date && date !== (input.couple.wedding_date ?? "")) body.wedding_date = date;
  const venue = input.venueName.trim();
  if (venue && venue !== (input.couple.venue_name ?? "")) body.venue_name = venue;
  const city = input.venueCity.trim();
  if (city && city !== (input.couple.venue_city ?? "")) body.venue_city = city;
  if (input.style) body.design = applyStylePreset(input.couple.design, input.style);
  return body;
}

/** The look's first suggested photo, when the couple has no cover yet. Mirrors
 *  the Design page: a look never replaces a cover the couple chose. Returns the
 *  curated slug, or null when there is nothing to offer. */
export function suggestedCoverSlug(
  style: StylePresetSlug,
  coverImageUrl: string | null | undefined,
): string | null {
  if (coverImageUrl) return null;
  const slug = getStylePreset(style).suggestedPhotos?.[0];
  return slug && curatedPhotoUrl(slug) ? slug : null;
}

type Step = 1 | 2 | 3;

export function GuestSiteWizard({
  couple,
  onFinished,
  onSkip,
}: {
  couple: Couple;
  /** Receives the server's copy of the couple after the create call lands. */
  onFinished: (couple: Couple) => void;
  onSkip: () => void;
}) {
  const { t } = useT();
  const [step, setStep] = useState<Step>(1);
  // +1 when moving forward, -1 when going back: the incoming step slides in
  // from the side it is travelling from, rather than crossfading.
  const [direction, setDirection] = useState<1 | -1>(1);
  const [weddingDate, setWeddingDate] = useState(couple.wedding_date ?? "");
  const [venueName, setVenueName] = useState(couple.venue_name ?? "");
  const [venueCity, setVenueCity] = useState(couple.venue_city ?? "");
  const [style, setStyle] = useState<StylePresetSlug | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeStyle: StylePresetSlug = style ?? couple.design.style;
  const previewDesign: CoupleDesign = { ...couple.design, style: activeStyle };

  function goTo(next: Step) {
    setDirection(next > step ? 1 : -1);
    setStep(next);
  }

  async function finish(publish: boolean) {
    setBusy(true);
    setError(null);
    try {
      let r = await coupleApi.update(
        buildGuestSiteSetupBody({
          couple,
          style,
          weddingDate,
          venueName,
          venueCity,
          publish,
        }),
      );
      const cover = style ? suggestedCoverSlug(style, couple.cover_image_url) : null;
      if (cover) r = await coupleApi.chooseCoverPreset(cover);
      markGuestSiteSetupDone(couple.id);
      onFinished(r.couple);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("common.error_generic"));
    } finally {
      setBusy(false);
    }
  }

  function skip() {
    markGuestSiteSetupDone(couple.id);
    onSkip();
  }

  const stepEnterStyle = {
    "--step-dir": direction,
  } as CSSProperties;

  return (
    <section className="mx-auto w-full max-w-4xl py-6 sm:py-10">
      <header className="mb-6 flex items-center justify-between gap-3">
        <p className="eyebrow">{t("guest_site_setup.eyebrow")}</p>
        <ol className="flex items-center gap-1.5" aria-label={t("guest_site_setup.steps_aria")}>
          {([1, 2, 3] as const).map((n) => (
            <li
              key={n}
              aria-current={n === step ? "step" : undefined}
              className={`h-1.5 rounded-full transition-all ${
                n === step
                  ? "w-6 bg-ink-900 dark:bg-paper-100"
                  : "w-1.5 bg-paper-400 dark:bg-umber-600"
              }`}
            />
          ))}
        </ol>
      </header>

      {/* key on the step so each one mounts fresh and plays the slide once. */}
      <div key={step} className="guest-step" style={stepEnterStyle}>
        {step === 1 && (
          <div className="space-y-6">
            <div>
              <h2 className="font-serif text-3xl text-ink-900 sm:text-4xl dark:text-paper-50">
                {t("guest_site_setup.details_title")}
              </h2>
              <p className="mt-2 text-sm text-ink-600 dark:text-umber-200">
                {t("guest_site_setup.details_body")}
              </p>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1.5 block text-sm font-medium text-ink-800 dark:text-paper-100">
                  {t("guest_site_setup.date_label")}
                </span>
                <input
                  type="date"
                  className="input"
                  value={weddingDate}
                  onChange={(e) => setWeddingDate(e.target.value)}
                />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-sm font-medium text-ink-800 dark:text-paper-100">
                  {t("guest_site_setup.venue_name_label")}
                </span>
                <input
                  type="text"
                  className="input"
                  value={venueName}
                  onChange={(e) => setVenueName(e.target.value)}
                />
              </label>
              <label className="block sm:col-span-2">
                <span className="mb-1.5 block text-sm font-medium text-ink-800 dark:text-paper-100">
                  {t("guest_site_setup.venue_city_label")}
                </span>
                <input
                  type="text"
                  className="input"
                  value={venueCity}
                  onChange={(e) => setVenueCity(e.target.value)}
                />
              </label>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-6">
            <div>
              <h2 className="font-serif text-3xl text-ink-900 sm:text-4xl dark:text-paper-50">
                {t("guest_site_setup.look_title")}
              </h2>
              <p className="mt-2 text-sm text-ink-600 dark:text-umber-200">
                {t("guest_site_setup.look_body")}
              </p>
            </div>
            <SampleTable
              id="guest-site-looks"
              open
              design={previewDesign}
              onChoose={setStyle}
              brideName={couple.bride_name}
              groomName={couple.groom_name}
              weddingDate={weddingDate || null}
              fallbackName={couple.display_name}
              designForStyle={(slug) => applyStylePreset(couple.design, slug)}
              surface="site"
              coverUrl={couple.cover_image_url}
            />
          </div>
        )}

        {step === 3 && (
          <div className="space-y-6">
            <div>
              <h2 className="font-serif text-3xl text-ink-900 sm:text-4xl dark:text-paper-50">
                {t("guest_site_setup.review_title")}
              </h2>
              <p className="mt-2 text-sm text-ink-600 dark:text-umber-200">
                {t("guest_site_setup.review_body")}
              </p>
            </div>
            <dl className="divide-y divide-paper-300 rounded-2xl border border-paper-300 bg-white/60 dark:divide-umber-700 dark:border-umber-700 dark:bg-umber-900/40">
              <ReviewRow
                label={t("guest_site_setup.row_look")}
                value={t(getStylePreset(activeStyle).nameKey)}
              />
              <ReviewRow
                label={t("guest_site_setup.row_date")}
                value={weddingDate || t("guest_site_setup.not_set")}
              />
              <ReviewRow
                label={t("guest_site_setup.row_venue")}
                value={
                  [venueName.trim(), venueCity.trim()].filter(Boolean).join(", ") ||
                  t("guest_site_setup.not_set")
                }
              />
            </dl>
            <p className="text-xs text-ink-500 dark:text-umber-300">
              {t("guest_site_setup.publish_note")}
            </p>
            {error && (
              <p role="alert" className="text-sm text-amber-700 dark:text-amber-300">
                {error}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                className="btn-primary"
                disabled={busy}
                onClick={() => void finish(true)}
              >
                {busy && <Loader2 size={14} className="animate-spin" aria-hidden />}
                {busy ? t("guest_site_setup.saving") : t("guest_site_setup.publish")}
              </button>
              <button
                type="button"
                className="btn-outline"
                disabled={busy}
                onClick={() => void finish(false)}
              >
                {t("guest_site_setup.save_draft")}
              </button>
            </div>
          </div>
        )}
      </div>

      <footer className="mt-8 flex items-center justify-between gap-3">
        {step > 1 ? (
          <button
            type="button"
            className="btn-ghost"
            onClick={() => goTo((step - 1) as Step)}
            disabled={busy}
          >
            <ArrowLeft size={14} aria-hidden />
            {t("guest_site_setup.back")}
          </button>
        ) : (
          <button type="button" className="btn-ghost" onClick={skip} disabled={busy}>
            {t("guest_site_setup.skip")}
          </button>
        )}
        {step < 3 && (
          <button type="button" className="btn-primary" onClick={() => goTo((step + 1) as Step)}>
            {t("guest_site_setup.next")}
            <ArrowRight size={14} aria-hidden />
          </button>
        )}
      </footer>
    </section>
  );
}

function ReviewRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 px-4 py-3">
      <dt className="text-sm text-ink-500 dark:text-umber-300">{label}</dt>
      <dd className="text-right font-medium text-ink-900 dark:text-paper-50">{value}</dd>
    </div>
  );
}
