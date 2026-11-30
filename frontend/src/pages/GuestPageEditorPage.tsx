// Single couple-facing editor for the public guest-facing page. Replaces the
// older split between /app/wedding-site (publish + venue + cover) and
// /app/guest-portal (read-only preview of the gated /g/:slug/:code view).
// The merger reflects how couples actually think about the artifact: one
// thing they share with guests, with a public top section (anyone with the
// link) and a deeper post-RSVP-yes block that unlocks for confirmed guests.

import type { BillingStatusResponse } from "@shared/billing";
import type { Couple, Household } from "@shared/types";
import type { CoupleSupplier } from "@shared/couple_suppliers";
import type { CouplePick } from "@shared/picks";
import { type DirectorySupplier, findSupplierTwins } from "@shared/suppliers";
import { toPublicDesign } from "@shared/design";
import type { PublicWeddingScheduleEntry, PublicWeddingWebsiteView } from "@shared/wedding_website";
import type { ScheduleEvent } from "@shared/schedule";
import type { WishlistEntry } from "@shared/wishlist";
import {
  Check,
  ChevronRight,
  Clipboard,
  Copy,
  ExternalLink,
  Eye,
  Globe,
  Loader2,
  Lock,
  MessageCircle,
  Palette,
  Plus,
  RefreshCcw,
  MapPin,
  Trash2,
  Upload,
  Wand2,
} from "lucide-react";
import {
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  GuestSiteWizard,
  isGuestSiteSetupDone,
  markGuestSiteSetupDone,
} from "../components/GuestSiteWizard";
import { WeddingSiteView } from "../components/WeddingSiteView";
import { CoverPositioner } from "../components/design/CoverPositioner";
import { DirectoryTwinNotice } from "../components/DirectoryTwinNotice";
import { SupplierNameAutocomplete } from "../components/SupplierNameAutocomplete";
import { Dialog, Switch, useConfirm, useToast } from "../components/ui";
import type { VenueLocationValue } from "../components/VenueLocationPicker";
import { alreadyListedName, ApiError } from "../lib/api";
import {
  billingApi,
  coupleApi,
  coupleSupplierApi,
  householdApi,
  picksApi,
  placesApi,
  scheduleApi,
  supplierApi,
  wishlistApi,
} from "../lib/endpoints";
import { useT } from "../lib/i18n";
import { lazyWithReload } from "../lib/lazy_reload";
import { FormatToolbar } from "../lib/richtext";
import { setSelection } from "../lib/supplier_selection";
import { useDocumentMeta } from "../lib/seo";

// Leaflet map picker (~150KB) — lazy so it never ships to happy-dom and only
// loads when the couple opens "Add a venue".
const VenueLocationPicker = lazyWithReload(() => import("../components/VenueLocationPicker"));

/** Pre-made "Good to know" rows. They serialize back into the single
 *  `useful_info` text column as "Label: value" lines — ONLY the filled ones —
 *  so the guest page (which renders that column as pre-line text and hides the
 *  whole band when empty) shows exactly the rows the couple filled, with no
 *  schema change. */
const USEFUL_INFO_FIELDS = [
  {
    key: "parking",
    labelKey: "guest_page_editor.useful_field_parking",
    suggestionKey: "guest_page_editor.useful_suggestion_parking",
  },
  {
    key: "getting_there",
    labelKey: "guest_page_editor.useful_field_getting_there",
    suggestionKey: "guest_page_editor.useful_suggestion_getting_there",
  },
  {
    key: "transfer",
    labelKey: "guest_page_editor.useful_field_transfer",
    suggestionKey: "guest_page_editor.useful_suggestion_transfer",
  },
  {
    key: "accommodation",
    labelKey: "guest_page_editor.useful_field_accommodation",
    suggestionKey: "guest_page_editor.useful_suggestion_accommodation",
  },
] as const;

type UsefulInfoKey = (typeof USEFUL_INFO_FIELDS)[number]["key"];
type UsefulInfoFields = Record<UsefulInfoKey, string>;

const EMPTY_USEFUL_FIELDS: UsefulInfoFields = {
  parking: "",
  getting_there: "",
  transfer: "",
  accommodation: "",
};

/** Label variants (lowercased, no colon) recognised when re-parsing the stored
 *  text back into rows — current HU + EN labels, so the structured rows survive
 *  a locale switch. A line that matches none falls through to the free-form
 *  "other" box, so nothing the couple typed is ever lost. */
const USEFUL_INFO_PREFIXES: Record<string, UsefulInfoKey> = {
  parkolás: "parking",
  parking: "parking",
  megközelítés: "getting_there",
  "getting there": "getting_there",
  transzfer: "transfer",
  transfer: "transfer",
  szállás: "accommodation",
  accommodation: "accommodation",
  // Recovery: before these i18n keys existed, t() echoed the raw key, so rows
  // saved during that window were serialized with the key string as their
  // label. Recognise those too so a reload re-homes them into the right field
  // instead of dumping them into the free-form "other" box.
  "guest_page_editor.useful_field_parking": "parking",
  "guest_page_editor.useful_field_getting_there": "getting_there",
  "guest_page_editor.useful_field_transfer": "transfer",
  "guest_page_editor.useful_field_accommodation": "accommodation",
};

/** Split the stored `useful_info` text into the known rows + a free-form rest.
 *  Each "Label: value" line whose label is recognised fills its row (first hit
 *  wins); every other line is preserved verbatim in `other`. */
function parseUsefulInfo(text: string): { fields: UsefulInfoFields; other: string } {
  const fields: UsefulInfoFields = { ...EMPTY_USEFUL_FIELDS };
  const otherLines: string[] = [];
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*([^:]+?)\s*:\s*(.*)$/);
    const label = m?.[1]?.trim().toLowerCase();
    const key = label ? USEFUL_INFO_PREFIXES[label] : undefined;
    if (key && !fields[key]) {
      fields[key] = (m?.[2] ?? "").trim();
    } else {
      otherLines.push(line);
    }
  }
  return { fields, other: otherLines.join("\n").trim() };
}

/** Compose the filled rows (in catalog order) + the free-form rest back into a
 *  single text blob for the `useful_info` column. Empty rows are dropped, so the
 *  guest page only ever shows lines the couple actually wrote. */
function serializeUsefulInfo(
  fields: UsefulInfoFields,
  other: string,
  t: (key: string) => string,
): string {
  const lines: string[] = [];
  for (const f of USEFUL_INFO_FIELDS) {
    const v = fields[f.key].trim();
    if (v) lines.push(`${t(f.labelKey)}: ${v}`);
  }
  const rest = other.trim();
  if (rest) lines.push(rest);
  return lines.join("\n");
}

/** One venue the couple can choose from — either a directory venue they picked
 *  or a DIY "venue" entry they added. Carries the details a selection copies
 *  onto the couple row (name/city/address/phone + map coordinates). */
type VenueVendor = {
  id: string;
  name: string;
  city: string;
  address: string;
  phone: string;
  email: string;
  lat: number | null;
  lng: number | null;
  source: "self" | "directory";
};

/** One listing's contact details, or blanks. The catalogue response carries no
 *  contact values any more (only `has_contact_*`), so the venue the couple
 *  actually chose is asked for by itself. A failure degrades to empty fields,
 *  which the couple can type over, rather than blocking the picker.
 *
 *  Phone only: the endpoint no longer hands over a vendor's email to anyone, so
 *  prefilling it here would just copy a null into the couple's own card. They
 *  can still type an address the venue gave them directly. */
async function venueContactFields(id: string): Promise<{ phone: string; email: string }> {
  try {
    const c = await supplierApi.contact(id);
    return { phone: c.contact_phone ?? "", email: "" };
  } catch {
    return { phone: "", email: "" };
  }
}

/** Map a DIRECTORY venue to the picker's row shape. Used when the couple was
 *  about to add a venue by hand and it turned out to be one Weddly already
 *  lists: adopting it gets them the listing's own address, phone and pin
 *  instead of the blank fields their private copy would have had. */
async function directorySupplierToVenueVendor(d: DirectorySupplier): Promise<VenueVendor> {
  const contact = await venueContactFields(d.id);
  return {
    id: d.id,
    name: d.name,
    city: d.city ?? "",
    address: d.address ?? "",
    phone: contact.phone,
    email: contact.email,
    lat: d.lat,
    lng: d.lng,
    source: "directory",
  };
}

/** Map a freshly-created DIY venue supplier to the picker's row shape. */
function coupleSupplierToVenueVendor(s: CoupleSupplier): VenueVendor {
  return {
    id: s.id,
    name: s.name,
    city: s.city ?? "",
    address: s.address ?? "",
    phone: s.contact_phone ?? "",
    email: s.contact_email ?? "",
    lat: s.lat,
    lng: s.lng,
    source: "self",
  };
}

/** The venue picker: the couple chooses their wedding venue from the venues
 *  among their OWN vendors (their picked venue + any DIY "venue" entries) — no
 *  free-typing. When the one they want isn't listed, "Add a venue" opens the
 *  map-backed add form. A free-typed legacy `currentName` (a venue set before
 *  this picker existed) shows as a read-only "current" row so nothing is lost. */
function VenuePicker({
  vendors,
  selectedId,
  currentName,
  busy,
  onSelect,
  onAdd,
  onRemove,
}: {
  vendors: VenueVendor[];
  selectedId: string | null;
  currentName: string;
  busy: boolean;
  onSelect: (v: VenueVendor) => void;
  onAdd: () => void;
  onRemove: () => void;
}) {
  const { t } = useT();
  // A free-text venue with no matching vendor row — surfaced so an existing
  // couple keeps their venue and can upgrade it to a mapped one via "Add".
  const legacyName =
    currentName.trim() && !vendors.some((v) => v.name.trim() === currentName.trim())
      ? currentName.trim()
      : "";
  const hasVenue = Boolean(selectedId) || Boolean(legacyName);

  return (
    <div className="flex flex-col gap-3">
      {vendors.length === 0 && !legacyName && (
        <p className="text-sm text-ink-500 dark:text-umber-300">{t("venue_picker.empty")}</p>
      )}

      {(legacyName || vendors.length > 0) && (
        <ul className="flex flex-col gap-2" aria-label={t("wedding_site_editor.venue_label")}>
          {legacyName && (
            <li>
              <span className="flex items-center gap-2.5 rounded-xl border border-paper-300 bg-paper-50 px-3.5 py-3 text-left dark:border-umber-700 dark:bg-umber-800/50">
                <MapPin
                  size={16}
                  className="shrink-0 text-ink-400 dark:text-umber-300"
                  aria-hidden
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-ink-900 dark:text-paper-50">
                    {legacyName}
                  </span>
                  <span className="block text-[11px] text-ink-500 dark:text-umber-300">
                    {t("venue_picker.legacy_hint")}
                  </span>
                </span>
              </span>
            </li>
          )}
          {vendors.map((v) => {
            const selected = v.id === selectedId;
            const detail = v.address || v.city;
            return (
              <li key={v.id}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onSelect(v)}
                  aria-pressed={selected}
                  className={`flex w-full items-center gap-2.5 rounded-xl border px-3.5 py-3 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ink-700 disabled:opacity-60 dark:focus-visible:ring-paper-100 ${
                    selected
                      ? "border-ink-900 bg-paper-100 dark:border-paper-200/70 dark:bg-umber-700"
                      : "border-paper-300 bg-white hover:border-paper-400 dark:border-umber-700 dark:bg-umber-800 dark:hover:border-umber-600"
                  }`}
                >
                  <MapPin
                    size={16}
                    className="shrink-0 text-blush-700 dark:text-blush-300"
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-ink-900 dark:text-paper-50">
                      {v.name}
                    </span>
                    {detail && (
                      <span className="block truncate text-[11px] text-ink-500 dark:text-umber-300">
                        {detail}
                      </span>
                    )}
                  </span>
                  {selected && (
                    <span
                      className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-ink-900 text-paper-50 dark:bg-paper-100 dark:text-umber-900"
                      aria-hidden
                    >
                      <Check size={13} strokeWidth={3} />
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <button
          type="button"
          onClick={onAdd}
          className="inline-flex items-center gap-1.5 self-start rounded-full border border-dashed border-paper-400 px-3.5 py-2 text-sm font-medium text-ink-700 transition-colors hover:border-blush-300 hover:bg-paper-100/60 dark:border-umber-600 dark:text-paper-100 dark:hover:bg-umber-700/50"
        >
          <Plus size={15} aria-hidden />
          {t("venue_picker.add_cta")}
        </button>
        {hasVenue && (
          <button
            type="button"
            disabled={busy}
            onClick={onRemove}
            className="text-sm font-medium text-ink-500 underline decoration-ink-300 underline-offset-2 transition-colors hover:text-blush-700 disabled:opacity-60 dark:text-umber-300 dark:decoration-umber-600 dark:hover:text-blush-300"
          >
            {t("venue_picker.remove_cta")}
          </button>
        )}
      </div>
    </div>
  );
}

/** Add-a-venue form (rendered inside the venue dialog when "Add" is chosen).
 *  Creates a DIY "venue" couple-supplier and hands it back so the parent can
 *  select it. The Leaflet map picker is lazy so its bundle only loads here.
 *
 *  THE NAME IS THE ONLY REQUIREMENT. Address, map pin, email and phone are all
 *  nullable on `couple_suppliers` and the create endpoint takes them as null,
 *  so gating Save on a placed pin was a client-side invention: a couple who
 *  knows only "Hertelendy Kastély" could not record their own venue, and the
 *  dead Save button never said which field was holding it. Everything past the
 *  name refines the entry — the map marker, the one-tap call — and can arrive
 *  later through the same form. */
function AddVenueForm({
  initialName,
  directory,
  onCancel,
  onCreated,
}: {
  initialName: string;
  /** Directory venues the typed name is checked against, so a couple about to
   *  hand-add "Hertelendy Kastély" is steered to the real listing instead of
   *  minting a blank private copy of it. Empty disables the check. */
  directory: readonly DirectorySupplier[];
  onCancel: () => void;
  onCreated: (v: VenueVendor) => void;
}) {
  const { t } = useT();
  const toast = useToast();
  const [name, setName] = useState(initialName);
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [loc, setLoc] = useState<VenueLocationValue>({
    address: "",
    city: "",
    lat: null,
    lng: null,
  });
  const [saving, setSaving] = useState(false);
  // "I know, it's a different venue" — reset on every name change so a fresh
  // name gets a fresh check.
  const [twinOverride, setTwinOverride] = useState(false);

  // Everything here is a venue, so the category is fixed rather than chosen.
  const twins = directory.length === 0 ? [] : findSupplierTwins(name, "venue", directory, 3);
  const twinBlocks = !twinOverride && twins.some((tw) => tw.exact);

  const canSave = name.trim().length > 0 && !saving && !twinBlocks;

  async function submit() {
    if (!canSave) return;
    setSaving(true);
    try {
      const r = await coupleSupplierApi.create({
        name: name.trim(),
        category: "venue",
        city: loc.city.trim() || null,
        address: loc.address.trim() || null,
        lat: loc.lat,
        lng: loc.lng,
        contact_email: email.trim() || null,
        contact_phone: phone.trim() || null,
        // Said "this is a different venue" to the notice above — the server runs
        // the same check against every listing, so it has to hear that too.
        confirm_not_listed: twinOverride,
      });
      onCreated(coupleSupplierToVenueVendor(r.supplier));
    } catch (err) {
      // The notice above only knows the venues this page loaded; the server
      // checks all of them. Same steer, just later.
      const listed = alreadyListedName(err);
      if (listed !== null) {
        toast.info(t("suppliers.submit.err_already_listed", { name: listed }));
        onCancel();
        return;
      }
      toast.error(
        err instanceof ApiError ? err.message : t("wedding_site_editor.save_error_generic"),
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {/* Typing a name searches the venues the couple can already choose from,
          because the best outcome of this form is that it is never submitted:
          a picked listing arrives with its address, pin and phone, while a
          hand-typed one starts blank and has to be filled in by hand. The
          duplicate warning below still runs, and still has the last word. */}
      <SupplierNameAutocomplete
        id="add-venue-name"
        label={t("venue_picker.name_label")}
        value={name}
        options={directory}
        onChange={(v) => {
          setName(v);
          setTwinOverride(false);
        }}
        onPick={(d) => {
          void directorySupplierToVenueVendor(d).then(onCreated);
        }}
        placeholder={t("wedding_site_editor.venue_placeholder")}
        maxLength={120}
        hint={t("venue_picker.suggestion_hint")}
      />

      {twins.length > 0 && (
        <DirectoryTwinNotice
          twins={twins}
          blocking={twinBlocks}
          busy={saving}
          // Adopting skips the private row entirely: the listing becomes the
          // couple's venue pick and the guest page takes its address, phone and
          // pin, which is the whole reason to prefer it.
          onUse={(d) => {
            void directorySupplierToVenueVendor(d).then(onCreated);
          }}
          onDismiss={() => setTwinOverride(true)}
        />
      )}

      <Suspense
        fallback={
          <div className="flex h-[320px] items-center justify-center rounded-2xl border border-paper-300 dark:border-umber-700">
            <Loader2 size={20} className="animate-spin text-ink-400" aria-hidden />
          </div>
        }
      >
        <VenueLocationPicker value={loc} onChange={setLoc} />
      </Suspense>

      {/* Both marked optional, because they always were — the couple just had
          no way to know, so an empty pair read as an unfinished form. */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div>
          <label htmlFor="add-venue-email" className="field-label">
            {t("venue_picker.email_label")}
            <span className="ml-1.5 font-normal normal-case tracking-normal text-ink-400 dark:text-umber-300">
              {t("common.optional")}
            </span>
          </label>
          <input
            id="add-venue-email"
            type="email"
            className="input"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            maxLength={200}
            autoComplete="off"
          />
        </div>
        <div>
          <label htmlFor="add-venue-phone" className="field-label">
            {t("venue_picker.phone_label")}
            <span className="ml-1.5 font-normal normal-case tracking-normal text-ink-400 dark:text-umber-300">
              {t("common.optional")}
            </span>
          </label>
          <input
            id="add-venue-phone"
            type="tel"
            className="input"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            maxLength={40}
            autoComplete="off"
          />
        </div>
      </div>

      <div className="flex justify-end gap-2 pt-1">
        <button type="button" className="btn-ghost" onClick={onCancel} disabled={saving}>
          {t("common.cancel")}
        </button>
        <button
          type="button"
          className="btn-primary"
          onClick={() => void submit()}
          disabled={!canSave}
        >
          {saving ? t("wedding_site_editor.save_saving") : t("venue_picker.save_cta")}
        </button>
      </div>
    </div>
  );
}

/** Turns the greyed example in a field into real, editable text.
 *
 *  Icon-only, and only while the field is empty: the placeholder already shows
 *  what would land there, so a labelled "Insert suggestion" button would be the
 *  same sentence twice. It disappears the moment the couple types, because from
 *  then on the only thing it could do is overwrite their own words.
 *
 *  Deliberately per-field rather than one "fill everything": the suggestions are
 *  plausible-sounding facts about a wedding that isn't theirs, and a single tap
 *  that publishes five of those to the guest page is a trap. One tap, one field,
 *  one decision. */
function SuggestionButton({
  show,
  label,
  onApply,
  align = "center",
}: {
  show: boolean;
  label: string;
  onApply: () => void;
  /** `top` for the multi-line box, where vertical centring would park the
   *  button in the middle of the couple's paragraph. */
  align?: "center" | "top";
}) {
  if (!show) return null;
  return (
    <button
      type="button"
      onClick={onApply}
      aria-label={label}
      title={label}
      className={`absolute right-1.5 inline-flex h-7 w-7 items-center justify-center rounded-full text-ink-400 transition-colors hover:bg-paper-200 hover:text-ink-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-ink-700 dark:text-umber-300 dark:hover:bg-umber-700 dark:hover:text-paper-100 dark:focus-visible:ring-paper-100 ${
        align === "top" ? "top-1.5" : "top-1/2 -translate-y-1/2"
      }`}
    >
      <Wand2 size={14} aria-hidden="true" />
    </button>
  );
}

export default function GuestPageEditorPage() {
  const { t, locale } = useT();
  useDocumentMeta("seo.guest_page_title", "seo.guest_page_description");
  const toast = useToast();

  const confirm = useConfirm();
  const navigate = useNavigate();

  const [couple, setCouple] = useState<Couple | null>(null);
  // First-run setup for a site that is still a draft. Decided once on load
  // (see the load effect) and cleared by finishing or skipping the wizard.
  const [setupOpen, setSetupOpen] = useState(false);
  // Billing snapshot — drives the planner-managed "unlock guest-page editing"
  // CTA. A planner-managed viewer without the add-on can buy back editing of
  // just this page at 70% off; with the add-on on, the backend already permits
  // /api/couples/current edits, so the editor behaves normally.
  const [billingStatus, setBillingStatus] = useState<BillingStatusResponse | null>(null);
  const [addonBusy, setAddonBusy] = useState(false);
  const [events, setEvents] = useState<ScheduleEvent[]>([]);
  const [isPublic, setIsPublic] = useState(false);
  // Reveal the exact venue pin (and the embedded map) to everyone, not just
  // confirmed guests. This is a `design.web.venueMap` flag, but it is a privacy
  // gate rather than a look, so it lives here beside publish, not on the design
  // page. Kept in its own state (patched immediately, not through the text
  // debounce) since a single boolean does not belong in the field auto-save.
  const [venueMap, setVenueMap] = useState(false);
  const [venueMapBusy, setVenueMapBusy] = useState(false);
  const [venueName, setVenueName] = useState("");
  const [venueCity, setVenueCity] = useState("");
  // Exact wedding date (ISO YYYY-MM-DD, or "" for none/fuzzy). Editable here
  // because the date is the hero's signature element; saving folds it into an
  // `exact` goal server-side, which also updates the dashboard.
  const [weddingDate, setWeddingDate] = useState("");
  const [coverImageUrl, setCoverImageUrl] = useState("");
  // Cover focal point (object-position %, 0..100) + zoom (100..300) + band
  // height override (50..200, null = the page's fixed aspect-ratio classes).
  // Adjusted by dragging/sliding in the positioner below; persisted separately
  // from the debounced text auto-save (a drag/slide commits on release).
  const [coverPositionX, setCoverPositionX] = useState(50);
  const [coverPositionY, setCoverPositionY] = useState(50);
  const [coverScale, setCoverScale] = useState(100);
  const [coverHeight, setCoverHeight] = useState<number | null>(null);
  const [guestPageIntro, setGuestPageIntro] = useState("");
  // "Good to know" is edited as pre-made labelled rows (+ a free-form rest),
  // but still persisted into the single `useful_info` text column.
  const [usefulFields, setUsefulFields] = useState<UsefulInfoFields>(EMPTY_USEFUL_FIELDS);
  const [usefulOther, setUsefulOther] = useState("");
  const [postRsvpContent, setPostRsvpContent] = useState("");
  // The couple's gift list, mapped to the guest-facing shape so the preview's
  // "For confirmed guests" band renders the real wishlist. Managed on
  // /app/wishlist; here it's read-only preview + a deep link to edit.
  const [wishlistPreview, setWishlistPreview] = useState<WishlistEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Per-household share rows — Phase 3 of the guest-page merger. Hidden behind
  // a <details> below the main share block so the page doesn't grow vertically
  // for couples that don't need it. We keep these in their own state slice (vs
  // refetching with the couple) because rotating a code returns just the new
  // code, and we patch the local row rather than round-tripping the whole list.
  const [households, setHouseholds] = useState<Household[]>([]);
  const [rotatingId, setRotatingId] = useState<number | null>(null);
  // The venues among the couple's OWN vendors, offered by the guest-page venue
  // picker: the picked directory venue (if any) + every DIY "venue" entry, each
  // carrying its address/coords/contact. `venuePickId` is the currently chosen
  // one (the `venue`-category pick). Loaded in its own effect so a supplier-API
  // hiccup never blocks the main couple/schedule/household load.
  const [venueVendors, setVenueVendors] = useState<VenueVendor[]>([]);
  // The directory's venues, kept from the same fetch that resolves the pick.
  // Feeds the add-form's "already on Weddly?" check.
  const [directoryVenues, setDirectoryVenues] = useState<DirectorySupplier[]>([]);
  const [venuePickId, setVenuePickId] = useState<string | null>(null);
  // List ↔ add-a-venue mode inside the venue dialog, and a busy flag while a
  // selection is being persisted.
  const [venueMode, setVenueMode] = useState<"list" | "add">("list");
  const [venueBusy, setVenueBusy] = useState(false);
  // Cover-image upload — the server persists the file and the new URL into
  // the couples row in the same transaction, so the upload bypasses the
  // dirty/save flow. We track only the in-flight bit + hidden file input
  // ref; on success we patch the local `couple` + `coverImageUrl` to the
  // returned `/uploads/couples/<id>/cover.<ext>?v=…` value.
  const [coverUploading, setCoverUploading] = useState(false);
  const [coverDragOver, setCoverDragOver] = useState(false);
  const coverFileInputRef = useRef<HTMLInputElement>(null);
  // Bold/ toolbar targets for the "Good to know" fields — one ref per
  // labelled row, keyed the same as usefulFields, plus the free-form textarea.
  const usefulFieldRefs = useRef<Partial<Record<UsefulInfoKey, HTMLInputElement | null>>>({});
  const usefulOtherRef = useRef<HTMLTextAreaElement>(null);
  // Which structured field is being edited in a modal sheet (click-to-edit on
  // the preview opens these instead of scrolling to a form). null = closed.
  const [editPanel, setEditPanel] = useState<
    "cover" | "useful" | "date" | "schedule" | "venue" | null
  >(null);

  // The venue map pin. `pinDraft` non-null = the pin editor dialog is open. It
  // edits the couple's own location_lat/lng (what the public map reads) through a
  // draggable Leaflet pin, seeded from any stored coords or, failing that, a
  // best-effort forward-geocode of the venue text so the couple only nudges it.
  const [pinDraft, setPinDraft] = useState<VenueLocationValue | null>(null);
  const [pinBusy, setPinBusy] = useState(false);
  const [pinSeeding, setPinSeeding] = useState(false);
  const openVenuePin = useCallback(async () => {
    if (!couple) return;
    const base: VenueLocationValue = {
      address: couple.venue_address ?? "",
      city: couple.venue_city ?? "",
      lat: couple.location_lat ?? null,
      lng: couple.location_lng ?? null,
    };
    setPinDraft(base);
    if (base.lat != null && base.lng != null) return; // already pinned — just move it
    const query = (
      couple.venue_address ||
      [couple.venue_name, couple.venue_city].filter(Boolean).join(", ") ||
      couple.venue_name ||
      couple.venue_city ||
      ""
    ).trim();
    if (!query) return;
    setPinSeeding(true);
    try {
      const r = await placesApi.search(query, { lang: locale });
      const hit = r.places.find((p) => p.lat != null && p.lng != null);
      if (hit && hit.lat != null && hit.lng != null) {
        const { lat, lng, locality } = hit;
        setPinDraft((d) => (d ? { ...d, lat, lng, city: d.city || locality || "" } : d));
      }
    } catch {
      /* best-effort seed — the couple can search the address or tap the map */
    } finally {
      setPinSeeding(false);
    }
  }, [couple, locale]);

  // Deep-link `?edit=venue` (the design page's "add venue location" prompt) opens
  // the pin editor once the couple has loaded, then strips the param so a refresh
  // or back-nav doesn't re-pop the dialog. `?edit=venue_manage` (the dashboard
  // Kulcsinfó card, for a venue with no directory link to open its own page)
  // opens the pick/remove dialog instead — same strip-after-open shape.
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    const wants = searchParams.get("edit");
    if (!couple || (wants !== "venue" && wants !== "venue_manage")) return;
    if (wants === "venue") void openVenuePin();
    else setEditPanel("venue");
    const next = new URLSearchParams(searchParams);
    next.delete("edit");
    setSearchParams(next, { replace: true });
  }, [searchParams, couple, openVenuePin, setSearchParams]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      coupleApi.current(),
      scheduleApi.list(),
      householdApi.list(),
      wishlistApi.list().catch(() => ({ items: [] })),
    ])
      .then(([cR, sR, hR, wR]) => {
        if (cancelled) return;
        // Map the editor's WishlistItem rows to the guest-facing WishlistEntry
        // shape (interest/pledge fields are guest-runtime only → zeroed here).
        setWishlistPreview(
          wR.items.map((it) => ({
            id: it.id,
            title: it.title,
            description: it.description,
            kind: it.kind,
            target_amount_minor: it.target_amount_minor,
            currency: it.currency,
            url: it.url,
            image_url: it.image_url,
            image_kind: it.image_kind,
            icon: it.icon,
            interest_count: 0,
            pledged_amount_minor: 0,
            viewer_has_interest: false,
            viewer_pledged_amount_minor: null,
          })),
        );
        if (cR.couple) {
          setCouple(cR.couple);
          setSetupOpen(!cR.couple.is_public && !isGuestSiteSetupDone(cR.couple.id));
          setIsPublic(cR.couple.is_public);
          setVenueMap(cR.couple.design.web.venueMap);
          setVenueName(cR.couple.venue_name ?? "");
          setVenueCity(cR.couple.venue_city ?? "");
          setWeddingDate(cR.couple.wedding_date ?? "");
          setCoverImageUrl(cR.couple.cover_image_url ?? "");
          setCoverPositionX(cR.couple.cover_position_x ?? 50);
          setCoverPositionY(cR.couple.cover_position_y ?? 50);
          setCoverScale(cR.couple.cover_scale ?? 100);
          setCoverHeight(cR.couple.cover_height ?? null);
          setGuestPageIntro(cR.couple.guest_page_intro ?? "");
          {
            const parsed = parseUsefulInfo(cR.couple.useful_info ?? "");
            setUsefulFields(parsed.fields);
            setUsefulOther(parsed.other);
          }
          setPostRsvpContent(cR.couple.post_rsvp_content ?? "");
        }
        setEvents(sR.events);
        // Hide the host-couple's own household — they don't need a personal
        // RSVP link to themselves. Other auto-created singletons stay visible
        // since they represent real guests the couple still has to brief.
        setHouseholds(hR.households.filter((h) => !h.is_couple_household));
      })
      .catch(() => {
        // Without this, a failed load used to silently render the blank
        // editor; surface it so the user knows to retry instead.
        if (!cancelled) setError(t("common.error_generic"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Resolve the couple's own venue vendors for the picker. Each call is wrapped
  // so a single failure degrades to "no options" rather than throwing.
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      picksApi.list().catch(() => ({ picks: [] as CouplePick[] })),
      coupleSupplierApi.list().catch(() => ({ suppliers: [] as CoupleSupplier[] })),
      supplierApi.list("venue").catch(() => ({ suppliers: [] as DirectorySupplier[] })),
    ]).then(async ([pR, csR, dR]) => {
      if (cancelled) return;
      setDirectoryVenues(dR.suppliers);
      const out: VenueVendor[] = [];
      const seen = new Set<string>();
      const push = (v: VenueVendor) => {
        if (!v.name.trim() || seen.has(v.id)) return;
        seen.add(v.id);
        out.push(v);
      };
      // The explicit "this is our venue" pick leads — include it when it points
      // at a directory listing (a real venue vendor the couple chose).
      const venuePick = pR.picks.find((p) => p.category === "venue");
      if (venuePick) {
        const d = dR.suppliers.find((s) => s.id === venuePick.supplier_id);
        if (d) {
          // One contact fetch, for the one venue this couple picked. The
          // catalogue above no longer carries phone or email on its rows.
          const contact = await venueContactFields(d.id);
          if (cancelled) return;
          push({
            id: d.id,
            name: d.name,
            city: d.city ?? "",
            address: d.address ?? "",
            phone: contact.phone,
            email: contact.email,
            lat: d.lat,
            lng: d.lng,
            source: "directory",
          });
        }
      }
      // Then any DIY "venue" entries the couple added themselves.
      for (const s of csR.suppliers) {
        if (s.category === "venue") push(coupleSupplierToVenueVendor(s));
      }
      setVenueVendors(out);
      setVenuePickId(venuePick?.supplier_id ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Billing snapshot for the planner-managed unlock CTA. Best-effort: a failure
  // just means no CTA (the page still works through the server's own gating).
  useEffect(() => {
    let cancelled = false;
    billingApi
      .status()
      .then((s) => {
        if (!cancelled) setBillingStatus(s);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  // A planner-managed couple in viewer mode that hasn't switched on the add-on:
  // show the 70%-off unlock CTA. Once `guest_page_addon` is on the backend
  // permits the guest-page edits, so no CTA and no extra gating here.
  const plannerViewerNoAddon = Boolean(
    billingStatus?.billing.planner_managed &&
      !billingStatus.billing.entitled &&
      !billingStatus.billing.guest_page_addon,
  );
  const addonPaymentPending = billingStatus?.billing.guest_page_prepaid === true;
  const addonCheckoutEnabled = billingStatus?.guest_page_addon_checkout_enabled === true;

  async function onUnlockGuestPage() {
    setAddonBusy(true);
    try {
      const { url } = await billingApi.guestPageAddonCheckout();
      window.location.href = url;
    } catch {
      // 503 (price missing / billing disabled) or any failure → toast + recover.
      toast.error(t("guest_page_editor.addon_error"));
      setAddonBusy(false);
    }
  }

  const slug = couple?.slug ?? "";
  const publicUrl = slug ? `${window.location.origin}/w/${slug}` : null;

  // Eye-preview button: the bare /w/:slug page is only reachable once the
  // couple has a slug AND is_public (private == not-found by design), so we
  // only open the live tab when both hold and explain the gap via tooltip.
  const previewState: "ready" | "no_slug" | "not_published" = !slug
    ? "no_slug"
    : !isPublic
      ? "not_published"
      : "ready";
  const previewHint =
    previewState === "no_slug"
      ? t("guest_page_editor.preview_live_hint_no_slug")
      : previewState === "not_published"
        ? t("guest_page_editor.preview_live_hint_not_published")
        : t("guest_page_editor.preview_live_hint_ready");
  function onOpenLivePreview() {
    if (previewState !== "ready" || !publicUrl) return;
    window.open(publicUrl, "_blank", "noopener,noreferrer");
  }

  const venueTrimmed = venueName.trim();
  const coverTrimmed = coverImageUrl.trim();
  // Don't trim the markdown blocks — leading whitespace can be meaningful
  // in markdown (lists, code fences). The backend treats an empty string
  // as "clear the column" so the dirty check just compares to current.
  const venueChanged = venueTrimmed !== (couple?.venue_name ?? "");
  const venueCityTrimmed = venueCity.trim();
  const venueCityChanged = venueCityTrimmed !== (couple?.venue_city ?? "");
  const weddingDateChanged = weddingDate !== (couple?.wedding_date ?? "");
  const coverChanged = coverTrimmed !== (couple?.cover_image_url ?? "");
  const introChanged = guestPageIntro !== (couple?.guest_page_intro ?? "");
  // The labelled rows + free-form rest, composed back into the persisted text.
  const usefulInfoText = serializeUsefulInfo(usefulFields, usefulOther, t);
  const usefulInfoChanged = usefulInfoText !== (couple?.useful_info ?? "");
  const postRsvpChanged = postRsvpContent !== (couple?.post_rsvp_content ?? "");
  const publishChanged = isPublic !== Boolean(couple?.is_public);
  const dirty =
    venueChanged ||
    venueCityChanged ||
    weddingDateChanged ||
    coverChanged ||
    publishChanged ||
    introChanged ||
    usefulInfoChanged ||
    postRsvpChanged;

  // Persist the current form state. No manual Save button — edits auto-save
  // (debounced) via the effect below, and the venue input's Enter also calls
  // this through onSubmit. Quiet on success (the inline status line reflects
  // it); only failures surface, inline.
  async function save() {
    if (!couple || !dirty || saving) return;
    setSaving(true);
    setError(null);
    try {
      const body: Parameters<typeof coupleApi.update>[0] = {};
      if (publishChanged) body.is_public = isPublic;
      if (venueChanged) body.venue_name = venueTrimmed === "" ? null : venueTrimmed;
      if (venueCityChanged) body.venue_city = venueCityTrimmed === "" ? null : venueCityTrimmed;
      if (weddingDateChanged) body.wedding_date = weddingDate === "" ? null : weddingDate;
      if (coverChanged) body.cover_image_url = coverTrimmed === "" ? null : coverTrimmed;
      if (introChanged) body.guest_page_intro = guestPageIntro === "" ? null : guestPageIntro;
      if (usefulInfoChanged) body.useful_info = usefulInfoText === "" ? null : usefulInfoText;
      if (postRsvpChanged) body.post_rsvp_content = postRsvpContent === "" ? null : postRsvpContent;
      const r = await coupleApi.update(body);
      setCouple(r.couple);
      setIsPublic(r.couple.is_public);
      setVenueName(r.couple.venue_name ?? "");
      setVenueCity(r.couple.venue_city ?? "");
      setWeddingDate(r.couple.wedding_date ?? "");
      setCoverImageUrl(r.couple.cover_image_url ?? "");
      setGuestPageIntro(r.couple.guest_page_intro ?? "");
      {
        const parsed = parseUsefulInfo(r.couple.useful_info ?? "");
        setUsefulFields(parsed.fields);
        setUsefulOther(parsed.other);
      }
      setPostRsvpContent(r.couple.post_rsvp_content ?? "");
    } catch (err) {
      const msg =
        err instanceof ApiError ? err.message : t("wedding_site_editor.save_error_generic");
      setError(msg);
    } finally {
      setSaving(false);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void save();
  }

  // Adopt a venue vendor as the couple's venue: write the "our venue" pick and
  // copy the vendor's canonical details (name/city/address/phone + map coords)
  // onto the couple row so the guest page, its map pin, and the Kulcsinfó card
  // all agree. Persists immediately (mirrors KeyInfoCard's save), independent of
  // the debounced auto-save. Syncing venue_name/city keeps the auto-save's dirty
  // check from re-sending them.
  async function applyVenue(v: VenueVendor) {
    if (!couple || venueBusy) return;
    setVenueBusy(true);
    setError(null);
    setVenuePickId(v.id);
    setSelection(couple.id, "venue", v.id);
    try {
      const r = await coupleApi.update({
        venue_name: v.name.trim() || null,
        venue_city: v.city.trim() || null,
        venue_address: v.address.trim() || null,
        venue_phone: v.phone.trim() || null,
        location_lat: v.lat,
        location_lng: v.lng,
      });
      setCouple(r.couple);
      setVenueName(r.couple.venue_name ?? "");
      setVenueCity(r.couple.venue_city ?? "");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("wedding_site_editor.save_error_generic"));
    } finally {
      setVenueBusy(false);
    }
  }

  // Clear the venue entirely: the pick, the flattened name/city/address/phone
  // and the map pin, all in one call — the couple ends up back at the "no
  // venue" empty state everywhere it's rendered (dashboard, guest page, run
  // sheet). This is the only place a venue with no directory link (typed by
  // hand, or a stale pick the couple renamed away from) can be removed at
  // all: it never had a card to un-pick from the vendors list.
  async function removeVenue() {
    if (!couple || venueBusy) return;
    const ok = await confirm({
      title: t("venue_picker.remove_confirm_title"),
      body: t("venue_picker.remove_confirm_body"),
      confirmLabel: t("venue_picker.remove_confirm_action"),
      cancelLabel: t("common.cancel"),
      destructive: true,
    });
    if (!ok) return;
    setVenueBusy(true);
    setError(null);
    setVenuePickId(null);
    setSelection(couple.id, "venue", null);
    try {
      const r = await coupleApi.update({
        venue_name: null,
        venue_city: null,
        venue_address: null,
        venue_phone: null,
        location_lat: null,
        location_lng: null,
      });
      setCouple(r.couple);
      setVenueName(r.couple.venue_name ?? "");
      setVenueCity(r.couple.venue_city ?? "");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("wedding_site_editor.save_error_generic"));
    } finally {
      setVenueBusy(false);
    }
  }

  // A freshly-added venue: drop it into the list, select it, and return to the
  // list view.
  function handleVenueCreated(v: VenueVendor) {
    setVenueVendors((prev) => (prev.some((x) => x.id === v.id) ? prev : [...prev, v]));
    setVenueMode("list");
    void applyVenue(v);
  }

  // Debounced auto-save: ~900ms after the last edit, persist. Keyed on the
  // field values so each keystroke resets the timer; skipped while a save is
  // already in flight or nothing changed. The save closure is fresh on every
  // re-run, so the timeout always commits the latest values.
  useEffect(() => {
    if (!couple || !dirty || saving) return;
    const id = setTimeout(() => void save(), 900);
    return () => clearTimeout(id);
  }, [
    couple,
    dirty,
    saving,
    venueName,
    venueCity,
    coverImageUrl,
    guestPageIntro,
    usefulInfoText,
    postRsvpContent,
    isPublic,
  ]);

  async function copyText(text: string, successKey: "share_copied" | "url_copied") {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(
        successKey === "share_copied"
          ? t("guest_preview.share_copied")
          : t("wedding_site_editor.url_copied"),
      );
    } catch {
      toast.error(t("guest_preview.share_copy_failed"));
    }
  }

  /** Build the per-household personal share URL. Uses the Phase 2 nested
   *  route shape (/w/:slug/:code) so once Phase 2 lands the link goes
   *  straight to the public landing with the household preselected. If
   *  Phase 2 hasn't shipped yet the URL 404s on hit — acceptable, since
   *  the surfaces ship in the same PR sequence. */
  const buildHouseholdUrl = useCallback(
    (code: string) => (slug ? `${window.location.origin}/w/${slug}/${code}` : ""),
    [slug],
  );

  async function onCopyHouseholdLink(hh: Household) {
    const link = buildHouseholdUrl(hh.code);
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      toast.success(t("guest_preview.share_copied"));
    } catch {
      toast.error(t("guest_preview.share_copy_failed"));
    }
  }

  function onShareHouseholdWhatsapp(hh: Household) {
    const link = buildHouseholdUrl(hh.code);
    if (!link) return;
    const message = t("guest_page_editor.whatsapp_message_template", {
      guest_name: hh.label,
      link,
    });
    // wa.me is the official WhatsApp deep-link host — opens the share-sheet
    // on mobile, the desktop client (or web) on a laptop. Open in a new tab
    // so the planner stays on the editor.
    const url = `https://wa.me/?text=${encodeURIComponent(message)}`;
    window.open(url, "_blank", "noopener,noreferrer");
  }

  async function onRotateHouseholdCode(hh: Household) {
    const ok = await confirm({
      title: t("guest_page_editor.share_per_household_rotate_confirm_title"),
      body: t("guest_page_editor.share_per_household_rotate_confirm_body"),
      confirmLabel: t("guest_page_editor.share_per_household_rotate_confirm_action"),
      cancelLabel: t("common.cancel"),
      destructive: true,
    });
    if (!ok) return;
    setRotatingId(hh.id);
    try {
      const r = await householdApi.rotateCode(hh.id);
      // Patch the local row in-place; the rest of the household payload is
      // unchanged so we don't need a full re-fetch.
      setHouseholds((prev) =>
        prev.map((row) => (row.id === hh.id ? { ...row, code: r.household.code } : row)),
      );
      toast.success(t("guest_page_editor.share_per_household_rotate_success"));
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message
          : t("guest_page_editor.share_per_household_rotate_error");
      toast.error(msg);
    } finally {
      setRotatingId(null);
    }
  }

  async function onCopyAllHouseholdLinks() {
    if (households.length === 0 || !slug) return;
    // Tab-separated so a paste into Sheets / Excel / Numbers lights up the
    // two columns cleanly. Power-user escape hatch — most couples reach
    // for the per-row Copy / WhatsApp buttons above.
    const lines = households.map((hh) => `${hh.label}\t${buildHouseholdUrl(hh.code)}`);
    const blob = lines.join("\n");
    try {
      await navigator.clipboard.writeText(blob);
      toast.success(t("guest_page_editor.share_per_household_copy_all_success"));
    } catch {
      toast.error(t("guest_preview.share_copy_failed"));
    }
  }

  /** Pre-validate on the client so the user gets a HU/EN-localised error
   *  instead of the raw server response. Server enforces the same limits as
   *  the source of truth — these are mirrored constants for fast feedback. */
  const COVER_MAX_BYTES = 4 * 1024 * 1024;
  const COVER_MIME_OK = new Set(["image/jpeg", "image/png", "image/webp"]);

  // Shared upload path for both the file picker and the drag-and-drop zone.
  async function uploadCoverFile(file: File) {
    if (!COVER_MIME_OK.has(file.type)) {
      toast.error(t("wedding_site_editor.cover_upload_error_type"));
      return;
    }
    if (file.size > COVER_MAX_BYTES) {
      toast.error(t("wedding_site_editor.cover_upload_error_too_large"));
      return;
    }

    setCoverUploading(true);
    try {
      const r = await coupleApi.uploadCover(file);
      setCouple(r.couple);
      setCoverImageUrl(r.couple.cover_image_url ?? "");
      toast.success(t("wedding_site_editor.cover_upload_success"));
    } catch (err) {
      if (err instanceof ApiError) {
        // The upload endpoint stashes the granular `code` ("file_too_large",
        // "unsupported_type", "bad_multipart", …) into ApiError.detail; the
        // top-level err.code is the coarse "client_error" bucket from the
        // multipart fetch wrapper in endpoints.ts.
        const code = (err.detail as { code?: string } | null)?.code;
        if (code === "file_too_large") {
          toast.error(t("wedding_site_editor.cover_upload_error_too_large"));
        } else if (code === "unsupported_type") {
          toast.error(t("wedding_site_editor.cover_upload_error_type"));
        } else {
          toast.error(err.message || t("wedding_site_editor.cover_upload_error_generic"));
        }
      } else {
        toast.error(t("wedding_site_editor.cover_upload_error_generic"));
      }
    } finally {
      setCoverUploading(false);
    }
  }

  async function onCoverFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    // Reset the input value so re-picking the SAME file (e.g. after the user
    // edits it and re-tries) still fires onChange. Without this, identical
    // filenames silently no-op.
    e.target.value = "";
    if (!file) return;
    await uploadCoverFile(file);
  }

  function onCoverDragOver(e: DragEvent<HTMLDivElement>) {
    e.preventDefault(); // required so the browser permits the drop
    if (!coverUploading && !coverDragOver) setCoverDragOver(true);
  }

  function onCoverDragLeave(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setCoverDragOver(false);
  }

  async function onCoverDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setCoverDragOver(false);
    if (coverUploading) return;
    const file = e.dataTransfer.files?.[0];
    if (file) await uploadCoverFile(file);
  }

  // Synthesised preview in the exact shape the public /w/:slug endpoint returns,
  // so the editor preview renders through the SAME <WeddingSiteView> as the live
  // page — what the couple sees here IS what guests get. Editor-owned fields
  // read from live form state (venue/cover/intro/useful-info/post-RSVP) so a
  // ghost fills in the instant the couple types; the rest comes from the loaded
  // couple/events. Empty strings normalise to null so the component's "is this
  // set?" checks and ghost placeholders behave exactly like the live page.
  const previewView: PublicWeddingWebsiteView | null = couple
    ? {
        couple_slug: couple.slug ?? "",
        couple_display_name: couple.display_name,
        bride_name: null,
        groom_name: null,
        wedding_date: weddingDate === "" ? null : weddingDate,
        ceremony_kind: couple.ceremony_kind,
        venue_name: venueName.trim() === "" ? null : venueName.trim(),
        venue_city: venueCity.trim() === "" ? null : venueCity.trim(),
        cover_image_url: coverImageUrl.trim() === "" ? null : coverImageUrl.trim(),
        cover_position_x: coverPositionX,
        cover_position_y: coverPositionY,
        cover_scale: coverScale,
        cover_height: coverHeight,
        guest_page_intro: guestPageIntro.trim() === "" ? null : guestPageIntro,
        useful_info: usefulInfoText.trim() === "" ? null : usefulInfoText,
        // Read-only here: the menu is edited on the Design page's print tab,
        // beside the card it also feeds. The preview still shows it so this
        // editor is not lying about what the page contains.
        menu_card: couple?.menu_card ?? null,
        // Read-only here too: the slot photos are edited on /app/design, beside
        // the upload/preset picker. Carried through so this preview matches
        // what the real guest page renders instead of silently omitting them.
        site_image_1_url: couple.site_image_1_url ?? null,
        site_image_1_position_x: couple.site_image_1_position_x ?? 50,
        site_image_1_position_y: couple.site_image_1_position_y ?? 50,
        site_image_1_height: couple.site_image_1_height ?? null,
        site_image_2_url: couple.site_image_2_url ?? null,
        site_image_2_position_x: couple.site_image_2_position_x ?? 50,
        site_image_2_position_y: couple.site_image_2_position_y ?? 50,
        site_image_2_height: couple.site_image_2_height ?? null,
        location_lat: couple.location_lat,
        location_lng: couple.location_lng,
        location_radius_km: couple.location_radius_km,
        post_rsvp_content: postRsvpContent.trim() === "" ? null : postRsvpContent,
        schedule: events.map(
          (ev): PublicWeddingScheduleEntry => ({
            id: ev.id,
            label: ev.label,
            starts_at_minutes: ev.starts_at_minutes,
            duration_minutes: ev.duration_minutes,
            location: ev.location,
            notes: ev.notes,
            is_key_moment: ev.is_key_moment,
          }),
        ),
        wishlist: wishlistPreview,
        design: toPublicDesign(couple.design),
        fetched_at: Date.now(),
      }
    : null;

  // Double-verify before flipping publish on/off — it controls whether the
  // /w/… link is reachable by anyone, so it shouldn't toggle on a stray click.
  async function onTogglePublish() {
    const turningOn = !isPublic;
    const ok = await confirm({
      title: turningOn
        ? t("wedding_site_editor.publish_confirm_on_title")
        : t("wedding_site_editor.publish_confirm_off_title"),
      body: turningOn
        ? t("wedding_site_editor.publish_confirm_on_body")
        : t("wedding_site_editor.publish_confirm_off_body"),
      confirmLabel: turningOn
        ? t("wedding_site_editor.publish_confirm_on_cta")
        : t("wedding_site_editor.publish_confirm_off_cta"),
      cancelLabel: t("common.cancel"),
    });
    if (!ok) return;
    setIsPublic(turningOn);
  }

  const hasVenueCoords = couple?.location_lat != null && couple?.location_lng != null;

  // Reveal / hide the exact venue location on the public page. Confirmed on
  // turn-on only: showing a private address to anyone with the link is the
  // privacy expansion, hiding it again is always safe. Writes design straight
  // through rather than the debounce, and rolls back on failure.
  async function onToggleVenueMap() {
    if (!couple || venueMapBusy) return;
    const turningOn = !venueMap;
    if (turningOn) {
      const ok = await confirm({
        title: t("guest_page_editor.venue_map_confirm_title"),
        body: t("guest_page_editor.venue_map_confirm_body"),
        confirmLabel: t("guest_page_editor.venue_map_confirm_cta"),
        cancelLabel: t("common.cancel"),
      });
      if (!ok) return;
    }
    setVenueMap(turningOn);
    setVenueMapBusy(true);
    try {
      const r = await coupleApi.update({
        design: { ...couple.design, web: { ...couple.design.web, venueMap: turningOn } },
      });
      setCouple(r.couple);
      setVenueMap(r.couple.design.web.venueMap);
    } catch (err) {
      setVenueMap(!turningOn);
      setError(err instanceof ApiError ? err.message : t("wedding_site_editor.save_error_generic"));
    } finally {
      setVenueMapBusy(false);
    }
  }

  // Persist the dragged pin. Only the coordinates are written (that is all the
  // map needs); a blank venue_address/city is filled from the picker's resolved
  // text, but an address the couple already set is never overwritten by a
  // reverse-geocode. Leaves the venue-map toggle untouched — enabling it stays a
  // deliberate, separately-confirmed privacy step.
  async function saveVenuePin() {
    if (!couple || pinBusy) return;
    const draft = pinDraft;
    if (!draft || draft.lat == null || draft.lng == null) return;
    setPinBusy(true);
    try {
      const patch: Parameters<typeof coupleApi.update>[0] = {
        location_lat: draft.lat,
        location_lng: draft.lng,
      };
      if (!couple.venue_address && draft.address.trim()) patch.venue_address = draft.address.trim();
      if (!couple.venue_city && draft.city.trim()) patch.venue_city = draft.city.trim();
      const r = await coupleApi.update(patch);
      setCouple(r.couple);
      setPinDraft(null);
      toast.success(t("guest_page_editor.venue_pin_saved"));
    } catch (err) {
      toast.error(
        err instanceof ApiError ? err.message : t("wedding_site_editor.save_error_generic"),
      );
    } finally {
      setPinBusy(false);
    }
  }

  // Copy a couple the server just returned into the editor's own state, so the
  // fields the wizard wrote show up without a reload.
  function adoptCouple(c: Couple) {
    setCouple(c);
    setIsPublic(c.is_public);
    setVenueMap(c.design.web.venueMap);
    setVenueName(c.venue_name ?? "");
    setVenueCity(c.venue_city ?? "");
    setWeddingDate(c.wedding_date ?? "");
    setCoverImageUrl(c.cover_image_url ?? "");
  }

  if (setupOpen && couple) {
    return (
      <GuestSiteWizard
        couple={couple}
        onFinished={(c) => {
          adoptCouple(c);
          setSetupOpen(false);
        }}
        onSkip={() => setSetupOpen(false)}
      />
    );
  }

  return (
    <>
      {/* Title bar — carries the live autosave status next to the title so the
          couple always sees "saved" without hunting for it, plus "view live"
          (the public URL) one reach away. */}
      <header className="mb-6 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="sr-only font-grotesk font-semibold tracking-tight">
            {t("guest_page_editor.title")}
          </h1>
          {/* Publish state badge next to the title so the couple always knows,
              at a glance, whether guests can see the page (audit 5c). */}
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
              isPublic
                ? "bg-sage-100 text-sage-700 dark:bg-sage-500/20 dark:text-sage-300"
                : "bg-paper-200 text-ink-500 dark:bg-umber-800 dark:text-umber-200"
            }`}
          >
            {isPublic ? <Check size={12} strokeWidth={3} aria-hidden /> : null}
            {isPublic
              ? t("guest_page_editor.status_published")
              : t("guest_page_editor.status_draft")}
          </span>
          {/* Auto-save indicator — the page saves on its own ~900ms after the
              last edit, so this reassures rather than prompts a manual save. */}
          <span
            className="inline-flex items-center gap-1 text-xs text-ink-500 dark:text-umber-300"
            aria-live="polite"
          >
            {saving || dirty ? (
              <>
                <Loader2 size={12} className="animate-spin" aria-hidden />
                {t("wedding_site_editor.save_saving")}
              </>
            ) : (
              <>
                <Check size={12} strokeWidth={3} aria-hidden />
                {t("wedding_site_editor.save_success")}
              </>
            )}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Link to="/app/design" className="btn-outline btn-sm">
            <Palette size={14} aria-hidden />
            {t("nav.design")}
          </Link>
          <button
            type="button"
            className="btn-outline btn-sm"
            onClick={onOpenLivePreview}
            disabled={previewState !== "ready"}
            title={previewHint}
            aria-label={t("guest_page_editor.preview_live_aria")}
          >
            <Eye size={14} aria-hidden />
            {t("guest_page_editor.preview_live_label")}
          </button>
        </div>
      </header>

      {/* Planner-managed viewer unlock — the couple is view-only while their
          planner manages the wedding, but they can buy back editing of just
          their own guest page at 70% off. Hidden once the add-on is on (then
          the editor is fully usable). */}
      {plannerViewerNoAddon && (
        <section className="mb-6 rounded-2xl border border-blush-300 bg-blush-50 p-4 dark:border-blush-400/40 dark:bg-blush-950/30">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="flex items-center gap-2 font-grotesk text-base font-semibold tracking-tight text-blush-900 dark:text-blush-100">
                <Lock size={16} aria-hidden />
                {t(
                  addonPaymentPending
                    ? "guest_page_editor.addon_pending_title"
                    : "guest_page_editor.addon_unlock_title",
                )}
              </h2>
              <p className="mt-1 text-sm text-blush-800 dark:text-blush-200">
                {t(
                  addonPaymentPending
                    ? "guest_page_editor.addon_pending_body"
                    : "guest_page_editor.addon_unlock_body",
                )}
              </p>
            </div>
            {!addonPaymentPending && (
              <button
                type="button"
                className="btn-primary btn-sm shrink-0"
                onClick={() => void onUnlockGuestPage()}
                disabled={addonBusy || !addonCheckoutEnabled}
              >
                {addonBusy
                  ? t("guest_page_editor.addon_opening")
                  : addonCheckoutEnabled
                    ? t("guest_page_editor.addon_unlock_cta")
                    : t("guest_page_editor.addon_unavailable")}
              </button>
            )}
          </div>
        </section>
      )}

      {/* ── Guest-view preview (on top) ──────────────────────────────────
       *  The read-only "this is what your guest sees" view sits above the
       *  editor so the couple sees the result first. The divider labels the
       *  guest view directly below it; the editor (its own <details> summary
       *  is the boundary) follows underneath. */}
      <div
        className="mb-6 flex items-center gap-3 text-[11px] font-semibold uppercase tracking-[0.2em] text-ink-500 dark:text-umber-200"
        role="separator"
        aria-label={t("guest_page_editor.preview_divider_label")}
      >
        <span className="h-px flex-1 bg-paper-300 dark:bg-umber-700" aria-hidden />
        <span>{t("guest_page_editor.preview_divider_label")}</span>
        <span className="h-px flex-1 bg-paper-300 dark:bg-umber-700" aria-hidden />
      </div>

      <section data-tour-target="guest-page-preview" className="mb-8">
        <p className="mb-3 text-sm text-ink-600 dark:text-umber-200">
          {t("guest_page_editor.preview_subtitle")}
        </p>
        {loading ? (
          <p className="text-sm text-ink-500 dark:text-umber-300">{t("common.loading")}</p>
        ) : previewView ? (
          // Full-bleed editorial preview inside a framed "device" so the couple
          // sees the real guest-site structure (alternating bands), not a card.
          <div className="overflow-hidden rounded-2xl border border-paper-200 dark:border-umber-700">
            <WeddingSiteView
              view={previewView}
              household={null}
              tier="public"
              locale={locale}
              isPreview
              edit={{
                onEditCover: () => setEditPanel("cover"),
                onEditDate: () => setEditPanel("date"),
                onEditSchedule: () => setEditPanel("schedule"),
                onEditVenue: () => setEditPanel("venue"),
                onEditUsefulInfo: () => setEditPanel("useful"),
                // The menu has no panel here: it is edited on the Design page's
                // print tab, beside the card it also feeds, so there is exactly
                // one place to type a dish. Same hand-off as the wishlist.
                onEditMenu: () => navigate("/app/design/print"),
                onEditPostRsvp: () => navigate("/app/wishlist"),
              }}
              // Direct in-place editing of the prose fields. The setters feed
              // the same form state the dialogs use, so the existing debounced
              // autosave persists an inline edit just like a typed one. Venue is
              // edited in its own dialog (it needs the address autocomplete), so
              // it's not wired for inline here.
              inlineEdit={{
                intro: (s) => {
                  setGuestPageIntro(s);
                  toast.info(t("guest_page_editor.intro_suggestion_applied"));
                },
              }}
              // Starter welcome-note suggestions render under the empty inline
              // intro (relocated from the deleted bottom form).
              introSuggestions={[
                t("guest_page_editor.intro_suggestion_1"),
                t("guest_page_editor.intro_suggestion_3"),
                t("guest_page_editor.intro_suggestion_4"),
              ]}
            />
          </div>
        ) : (
          <p className="text-sm text-ink-500 dark:text-umber-300">{t("guest_preview.empty")}</p>
        )}
      </section>

      {/* ── Divider into the editor ──────────────────────────────────────
       *  Marks where the read-only guest view ends and the editing surface
       *  below begins. */}
      <div
        className="mb-6 flex items-center gap-3 text-[11px] font-semibold uppercase tracking-[0.2em] text-ink-500 dark:text-umber-200"
        role="separator"
        aria-label={t("guest_page_editor.editor_divider_label")}
      >
        <span className="h-px flex-1 bg-paper-300 dark:bg-umber-700" aria-hidden />
        <span>{t("guest_page_editor.editor_divider_label")}</span>
        <span className="h-px flex-1 bg-paper-300 dark:bg-umber-700" aria-hidden />
      </div>

      {/* ── Editor block (collapsible) ───────────────────────────────────
       *  Everything from the share artefact through the save button lives
       *  inside one <details>, so the couple can fold the whole editor
       *  shut and just compare the live preview below to what guests see.
       *  Open by default — the editor is the primary surface on this page. */}
      <details open className="group">
        {/* Inline-block summary so the click target is the chevron + label,
         *  not the full row width. Reduces accidental collapse from a stray
         *  click between sections. Chevron is a lucide icon for consistent
         *  rendering across OSes (no Unicode font-stack lottery). */}
        <summary className="list-none [&::-webkit-details-marker]:hidden">
          <span className="inline-flex cursor-pointer select-none items-center gap-1.5 rounded-md px-1.5 py-1 text-sm font-medium text-ink-700 transition hover:text-ink-900 hover:bg-paper-100 dark:text-umber-200 dark:hover:text-paper-50 dark:hover:bg-umber-800">
            <ChevronRight
              size={14}
              aria-hidden
              className="transition-transform group-open:rotate-90"
            />
            {t("guest_page_editor.editor_collapse_summary")}
          </span>
        </summary>
        <div className="mt-3">
          {/* ── Share ────────────────────────────────────────────────────────
           *  Two pieces side-by-side: the public /w/:slug URL (one share artefact
           *  for save-the-dates / Instagram bio) and the slug + /rsvp pair the
           *  couple uses to brief individual guests on how to RSVP. */}
          <section className="card !border-ink-900 dark:!border-paper-100/40">
            <h2 className="flex items-center gap-2 font-grotesk text-lg font-semibold tracking-tight text-ink-900 dark:text-paper-50">
              <Globe size={18} aria-hidden /> {t("guest_page_editor.section_share_title")}
            </h2>
            <p className="mt-1 text-sm text-ink-600 dark:text-umber-200">
              {t("guest_page_editor.section_share_body")}
            </p>

            {publicUrl ? (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => copyText(publicUrl, "url_copied")}
                  className="flex-1 min-w-0 rounded-xl border border-ink-900 bg-white px-3 py-2 text-left font-mono text-sm tabular-nums text-ink-900 transition hover:border-ink-700 dark:border-paper-100/40 dark:bg-umber-800 dark:text-paper-50 dark:hover:border-paper-100/60"
                  aria-label={t("wedding_site_editor.url_copied")}
                >
                  <span className="block truncate">{publicUrl}</span>
                </button>
                <button
                  type="button"
                  className="btn-outline btn-sm"
                  onClick={() => copyText(publicUrl, "url_copied")}
                >
                  <Clipboard size={14} aria-hidden />
                  {t("wedding_site_editor.url_copied")}
                </button>
                <a
                  href={publicUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn-outline btn-sm inline-flex"
                >
                  <ExternalLink size={14} aria-hidden />
                  {t("wedding_site_editor.url_open")}
                </a>
              </div>
            ) : (
              <p className="mt-3 rounded-xl border border-blush-300 bg-white px-3 py-2 text-sm text-ink-700 dark:border-blush-400/40 dark:bg-umber-800 dark:text-paper-100">
                {t("wedding_site_editor.url_no_slug")}
              </p>
            )}

            {slug && (
              <div className="mt-3 flex items-center gap-2 border-t border-paper-300 pt-3 dark:border-umber-700">
                <span className="text-[11px] uppercase tracking-wide text-ink-400 dark:text-umber-300">
                  {t("guest_preview.share_slug_label")}
                </span>
                <button
                  type="button"
                  className="inline-flex items-center gap-2 rounded-md border border-paper-300 px-2 py-0.5 font-mono text-sm uppercase tracking-[0.2em] text-ink-800 hover:border-paper-400 dark:border-umber-700 dark:text-paper-100 dark:hover:border-umber-600"
                  onClick={() => copyText(slug, "share_copied")}
                  aria-label={t("guest_preview.share_copy_slug_aria")}
                >
                  {slug}
                  <Copy size={14} aria-hidden />
                </button>
              </div>
            )}

            {/* ── Per-household share (Phase 3 of the guest-page merger) ─────
             *  Subordinate to the main share block — hidden in a <details>
             *  so couples that just want the single public URL don't have to
             *  scroll past a list. Once expanded, each household gets a row
             *  with a personal /w/:slug/:code link, copy + WhatsApp buttons,
             *  and a rotate-code action. */}
            {slug && households.length > 0 && (
              <details className="mt-3 rounded-xl border border-paper-300 bg-paper-50 px-4 py-2 dark:border-umber-700 dark:bg-umber-900/60">
                <summary className="cursor-pointer text-sm font-medium text-ink-800 dark:text-paper-100">
                  {t("guest_page_editor.share_per_household_summary")}
                </summary>
                <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
                  <p className="min-w-[16rem] flex-1 text-xs text-ink-600 dark:text-umber-200">
                    {t("guest_page_editor.share_per_household_subtitle")}
                  </p>
                  <button
                    type="button"
                    className="btn-outline btn-sm shrink-0"
                    onClick={onCopyAllHouseholdLinks}
                    aria-label={t("guest_page_editor.share_per_household_copy_all_aria")}
                  >
                    <Copy size={14} aria-hidden />
                    {t("guest_page_editor.share_per_household_copy_all")}
                  </button>
                </div>
                <ul className="mt-2 flex flex-col gap-1.5">
                  {households.map((hh) => {
                    const memberCount = hh.member_ids.length;
                    return (
                      <li
                        key={hh.id}
                        className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-lg border border-paper-300 bg-white px-3 py-2 dark:border-umber-700 dark:bg-umber-800"
                      >
                        <div className="flex min-w-0 flex-1 items-baseline gap-2">
                          <span className="truncate text-sm font-medium text-ink-900 dark:text-paper-50">
                            {hh.label}
                          </span>
                          <span className="shrink-0 text-xs text-ink-500 dark:text-umber-300">
                            {t("guest_page_editor.share_per_household_member_count", {
                              count: memberCount,
                            })}
                          </span>
                          <code className="hidden truncate font-mono text-xs uppercase tracking-[0.15em] text-ink-600 sm:inline dark:text-umber-200">
                            {hh.code}
                          </code>
                        </div>
                        <div className="flex shrink-0 gap-2">
                          <button
                            type="button"
                            className="btn-outline btn-sm"
                            onClick={() => onCopyHouseholdLink(hh)}
                            title={t("guest_page_editor.share_per_household_copy_link")}
                            aria-label={t("guest_page_editor.share_per_household_copy_link_aria", {
                              label: hh.label,
                            })}
                          >
                            <Copy size={14} aria-hidden />
                          </button>
                          <button
                            type="button"
                            className="btn-outline btn-sm"
                            onClick={() => onShareHouseholdWhatsapp(hh)}
                            aria-label={t("guest_page_editor.share_per_household_whatsapp_aria", {
                              label: hh.label,
                            })}
                          >
                            <MessageCircle size={14} aria-hidden />
                            {t("guest_page_editor.share_per_household_whatsapp")}
                          </button>
                          <button
                            type="button"
                            className="btn-outline btn-sm"
                            onClick={() => onRotateHouseholdCode(hh)}
                            disabled={rotatingId === hh.id}
                            aria-label={t("guest_page_editor.share_per_household_rotate_aria", {
                              label: hh.label,
                            })}
                          >
                            <RefreshCcw size={14} aria-hidden />
                            {t("guest_page_editor.share_per_household_rotate")}
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </details>
            )}

            {slug && loading && households.length === 0 && (
              <p className="mt-3 text-sm text-ink-400 dark:text-umber-300">{t("common.loading")}</p>
            )}

            {slug && !loading && households.length === 0 && (
              <p className="mt-3 text-sm text-ink-500 dark:text-umber-300">
                {t("guest_page_editor.share_per_household_empty")}
              </p>
            )}
          </section>

          <form onSubmit={onSubmit}>
            {/* ── Publish toggle ──────────────────────────────────────────── */}
            <section
              className={`card mt-6 border-2 ${
                isPublic
                  ? "border-sage-400 dark:border-sage-500"
                  : "border-paper-300 dark:border-umber-700"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="min-w-0 flex-1 lg:flex lg:items-baseline lg:gap-2">
                  <h2 className="shrink-0 font-grotesk text-lg font-semibold tracking-tight text-ink-900 dark:text-paper-50">
                    {t("wedding_site_editor.publish_title")}
                  </h2>
                  <p className="mt-1 text-sm text-ink-600 lg:mt-0 dark:text-umber-200">
                    {isPublic
                      ? t("wedding_site_editor.publish_body_on")
                      : t("wedding_site_editor.publish_body_off")}
                  </p>
                </div>
                <label className="inline-flex shrink-0 cursor-pointer items-center gap-3">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={isPublic}
                    onClick={onTogglePublish}
                    className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${
                      isPublic ? "bg-sage-500 dark:bg-sage-400" : "bg-paper-300 dark:bg-umber-700"
                    }`}
                  >
                    <span
                      className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${
                        isPublic ? "translate-x-6" : "translate-x-1"
                      }`}
                    />
                  </button>
                  <span className="text-sm font-medium text-ink-800 dark:text-paper-100">
                    {isPublic
                      ? t("wedding_site_editor.publish_label_on")
                      : t("wedding_site_editor.publish_label_off")}
                  </span>
                </label>
              </div>

              {/* Exact-location reveal. A privacy switch, so it sits inside the
                  publish card next to the other "who can see this" control, not
                  on the design page. Disabled until the couple has set a venue
                  location; the reveal is server-gated regardless. */}
              <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-paper-200 pt-4 dark:border-umber-700">
                <div className="min-w-0 flex-1">
                  <h3 className="text-sm font-medium text-ink-900 dark:text-paper-50">
                    {t("guest_page_editor.venue_map_label")}
                  </h3>
                  <p className="mt-0.5 text-sm text-ink-500 dark:text-umber-300">
                    {hasVenueCoords
                      ? t("guest_page_editor.venue_map_hint")
                      : t("guest_page_editor.venue_map_needs_location")}
                  </p>
                  <button
                    type="button"
                    onClick={() => void openVenuePin()}
                    className="mt-1.5 inline-flex items-center gap-1.5 text-sm font-medium text-blush-700 underline-offset-2 transition-colors hover:underline dark:text-blush-300"
                  >
                    <MapPin size={14} aria-hidden />
                    {hasVenueCoords
                      ? t("guest_page_editor.venue_pin_move_cta")
                      : t("guest_page_editor.venue_pin_set_cta")}
                  </button>
                </div>
                <Switch
                  checked={venueMap}
                  onChange={() => void onToggleVenueMap()}
                  disabled={!hasVenueCoords || venueMapBusy}
                  label={t("guest_page_editor.venue_map_label")}
                />
              </div>
            </section>

            {error && (
              <p className="field-error mt-4" role="alert">
                {error}
              </p>
            )}
          </form>
        </div>
      </details>

      {/* Cover editor — opened by clicking the hero / cover ghost in the
          preview. A modal sheet (bottom sheet on mobile) so the couple never
          scrolls to a form. Hosts upload + drag-drop + remove + the focal-point
          positioner; the raw URL input was dropped as a pre-upload relic. */}
      <Dialog
        open={editPanel === "cover"}
        role="dialog"
        closeOnBackdrop
        title={t("wedding_site_editor.cover_image_label")}
        onClose={() => setEditPanel(null)}
        footer={
          <button type="button" className="btn-primary" onClick={() => setEditPanel(null)}>
            {t("common.done")}
          </button>
        }
      >
        <div className="flex flex-col gap-3">
          <div
            onDragOver={onCoverDragOver}
            onDragLeave={onCoverDragLeave}
            onDrop={onCoverDrop}
            className={`flex flex-col gap-3 rounded-xl border border-dashed p-4 transition ${
              coverDragOver
                ? "border-sage-400 bg-sage-50 dark:border-sage-500 dark:bg-umber-800"
                : "border-paper-300 bg-paper-50 dark:border-umber-700 dark:bg-umber-800/40"
            }`}
          >
            <div className="flex items-center gap-3">
              {coverImageUrl ? (
                <img
                  src={coverImageUrl}
                  alt={t("wedding_site_editor.cover_upload_preview_alt")}
                  className="h-14 w-20 shrink-0 rounded-md border border-paper-300 object-cover dark:border-umber-700"
                />
              ) : (
                <div
                  className="flex h-14 w-20 shrink-0 items-center justify-center rounded-md border border-dashed border-paper-300 text-ink-400 dark:border-umber-700 dark:text-umber-300"
                  aria-hidden
                >
                  <Upload size={18} />
                </div>
              )}
              <input
                ref={coverFileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="sr-only"
                onChange={onCoverFileChange}
              />
              <button
                type="button"
                className="btn-outline btn-sm"
                disabled={coverUploading}
                onClick={() => coverFileInputRef.current?.click()}
              >
                <Upload size={14} aria-hidden />
                {coverUploading
                  ? t("wedding_site_editor.cover_upload_uploading")
                  : coverImageUrl
                    ? t("wedding_site_editor.cover_upload_replace")
                    : t("wedding_site_editor.cover_upload_button")}
              </button>
              {coverImageUrl && !coverUploading && (
                <button
                  type="button"
                  onClick={() => setCoverImageUrl("")}
                  aria-label={t("wedding_site_editor.cover_image_remove")}
                  title={t("wedding_site_editor.cover_image_remove")}
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-red-500 text-red-600 transition hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300 dark:border-red-400/60 dark:text-red-300 dark:hover:bg-red-400/15"
                >
                  <Trash2 size={14} aria-hidden />
                </button>
              )}
            </div>
            <p className="text-xs text-ink-400 dark:text-umber-300">
              {coverDragOver
                ? t("wedding_site_editor.cover_drop_active")
                : t("wedding_site_editor.cover_drop_hint")}
            </p>
          </div>
          {coverTrimmed !== "" && (
            <CoverPositioner
              src={coverTrimmed}
              x={coverPositionX}
              y={coverPositionY}
              scale={coverScale}
              height={coverHeight ?? 100}
              onChange={(nx, ny, ns, nh) => {
                setCoverPositionX(nx);
                setCoverPositionY(ny);
                setCoverScale(ns);
                setCoverHeight(nh);
              }}
              onCommit={(nx, ny, ns, nh) => {
                void coupleApi
                  .update({
                    cover_position_x: nx,
                    cover_position_y: ny,
                    cover_scale: ns,
                    cover_height: nh,
                  })
                  .catch(() => undefined);
              }}
              hint={t("wedding_site_editor.cover_position_hint")}
            />
          )}
        </div>
      </Dialog>

      {/* Good-to-know editor — opened by clicking the useful-info band in the
          preview. The 4 labelled rows + free-form box, lifted from the bottom
          form; serialize/parse stays in the editor so the shared renderer never
          carries the USEFUL_INFO_FIELDS catalog. */}
      <Dialog
        open={editPanel === "useful"}
        role="dialog"
        closeOnBackdrop
        title={t("guest_page_editor.useful_info_label")}
        onClose={() => setEditPanel(null)}
        footer={
          <button type="button" className="btn-primary" onClick={() => setEditPanel(null)}>
            {t("common.done")}
          </button>
        }
      >
        {/* One line, not a paragraph: every field already carries its own greyed
            example, so the only thing left to say is that those examples are
            ours and not theirs. */}
        <p className="mb-3 text-xs text-ink-500 dark:text-umber-300">
          {t("guest_page_editor.useful_info_hint")}
        </p>
        <div className="flex flex-col gap-2">
          {USEFUL_INFO_FIELDS.map((f) => (
            <div key={f.key} className="flex items-center gap-2">
              <label
                htmlFor={`guest-page-useful-${f.key}`}
                className="w-28 shrink-0 text-sm text-ink-600 dark:text-umber-200"
              >
                {t(f.labelKey)}
              </label>
              <FormatToolbar
                fieldRef={{
                  get current() {
                    return usefulFieldRefs.current[f.key] ?? null;
                  },
                }}
                value={usefulFields[f.key]}
                onChange={(next) => setUsefulFields((prev) => ({ ...prev, [f.key]: next }))}
                boldLabel={t("guest_page_editor.format_bold_label")}
                className="shrink-0"
              />
              <div className="relative flex-1">
                <input
                  ref={(el) => {
                    usefulFieldRefs.current[f.key] = el;
                  }}
                  id={`guest-page-useful-${f.key}`}
                  type="text"
                  className="input w-full pr-9 placeholder:text-ink-400 dark:placeholder:text-umber-400"
                  value={usefulFields[f.key]}
                  onChange={(e) =>
                    setUsefulFields((prev) => ({ ...prev, [f.key]: e.target.value }))
                  }
                  placeholder={t(f.suggestionKey)}
                  maxLength={500}
                />
                <SuggestionButton
                  show={usefulFields[f.key].trim() === ""}
                  label={t("guest_page_editor.useful_suggestion_apply")}
                  onApply={() => {
                    setUsefulFields((prev) => ({ ...prev, [f.key]: t(f.suggestionKey) }));
                    // Same toast the welcome-note suggestions use: "added, now
                    // edit it" is exactly what has to land here too.
                    toast.info(t("guest_page_editor.intro_suggestion_applied"));
                  }}
                />
              </div>
            </div>
          ))}
          <div className="mt-1">
            <div className="mb-1 flex items-center justify-between gap-2">
              <label
                htmlFor="guest-page-useful-other"
                className="block text-sm text-ink-600 dark:text-umber-200"
              >
                {t("guest_page_editor.useful_field_other_label")}
              </label>
              <FormatToolbar
                fieldRef={usefulOtherRef}
                value={usefulOther}
                onChange={setUsefulOther}
                boldLabel={t("guest_page_editor.format_bold_label")}
              />
            </div>
            <div className="relative">
              <textarea
                ref={usefulOtherRef}
                id="guest-page-useful-other"
                className="input w-full pr-9 placeholder:text-ink-400 dark:placeholder:text-umber-400"
                rows={3}
                value={usefulOther}
                onChange={(e) => setUsefulOther(e.target.value)}
                placeholder={t("guest_page_editor.useful_field_other_placeholder")}
                maxLength={4000}
              />
              <SuggestionButton
                show={usefulOther.trim() === ""}
                label={t("guest_page_editor.useful_suggestion_apply")}
                onApply={() => {
                  setUsefulOther(t("guest_page_editor.useful_field_other_placeholder"));
                  toast.info(t("guest_page_editor.intro_suggestion_applied"));
                }}
                align="top"
              />
            </div>
          </div>
        </div>
      </Dialog>

      {/* Date editor — clicking the hero date opens it here rather than jumping
          to the dashboard. Saving folds the scalar into an `exact` goal
          server-side, so the dashboard reflects it too. */}
      <Dialog
        open={editPanel === "date"}
        role="dialog"
        closeOnBackdrop
        title={t("guest_page_editor.date_panel_title")}
        onClose={() => setEditPanel(null)}
        footer={
          <button type="button" className="btn-primary" onClick={() => setEditPanel(null)}>
            {t("common.done")}
          </button>
        }
      >
        <div className="flex flex-col gap-2">
          <input
            type="date"
            className="input"
            value={weddingDate}
            onChange={(e) => setWeddingDate(e.target.value)}
            aria-label={t("guest_page_editor.date_panel_title")}
          />
          <p className="text-xs text-ink-500 dark:text-umber-300">
            {t("guest_page_editor.date_panel_hint")}
          </p>
        </div>
      </Dialog>

      {/* Schedule — clicking the schedule band shows the day's moments read-only
          plus an explicit link to the full editor (its CRUD is too rich to
          inline). No more surprise redirect. */}
      <Dialog
        open={editPanel === "schedule"}
        role="dialog"
        closeOnBackdrop
        title={t("guest_page_editor.schedule_panel_title")}
        onClose={() => setEditPanel(null)}
        footer={
          <Link to="/app/schedule" className="btn-primary">
            {t("guest_page_editor.schedule_panel_open_full")}
          </Link>
        }
      >
        {events.length === 0 ? (
          <p className="text-sm text-ink-500 dark:text-umber-300">
            {t("guest_page_editor.schedule_panel_empty")}
          </p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {events.map((ev) => (
              <li key={ev.id} className="flex items-baseline justify-between gap-3 text-sm">
                <span className="text-ink-700 dark:text-paper-100">{ev.label}</span>
                <span className="shrink-0 tabular-nums text-ink-500 dark:text-umber-300">
                  {`${Math.floor(ev.starts_at_minutes / 60)}:${String(
                    ev.starts_at_minutes % 60,
                  ).padStart(2, "0")}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Dialog>

      {/* Venue editor — clicking the location band opens it here. Two modes in
          one dialog: pick from the couple's venue vendors, or add a new one on
          the map. Selecting persists immediately (applyVenue), so the only
          footer is a Done button in list mode; the add form carries its own. */}
      <Dialog
        open={editPanel === "venue"}
        role="dialog"
        closeOnBackdrop={!venueBusy}
        title={
          venueMode === "add" ? t("venue_picker.add_title") : t("wedding_site_editor.venue_label")
        }
        onClose={() => {
          setEditPanel(null);
          setVenueMode("list");
        }}
        footer={
          venueMode === "list" ? (
            <button
              type="button"
              className="btn-primary"
              disabled={venueBusy}
              onClick={() => setEditPanel(null)}
            >
              {t("common.done")}
            </button>
          ) : undefined
        }
      >
        {venueMode === "list" ? (
          <VenuePicker
            vendors={venueVendors}
            selectedId={venuePickId}
            currentName={venueName}
            busy={venueBusy}
            onSelect={(v) => void applyVenue(v)}
            onAdd={() => setVenueMode("add")}
            onRemove={() => void removeVenue()}
          />
        ) : (
          <AddVenueForm
            // Prefill the name only when there are no vendors yet AND the couple
            // has a free-typed venue to carry forward (the legacy-row case).
            initialName={venueVendors.length === 0 ? venueName.trim() : ""}
            directory={directoryVenues}
            onCancel={() => setVenueMode("list")}
            onCreated={handleVenueCreated}
          />
        )}
      </Dialog>

      {/* Venue map pin editor — a draggable Leaflet pin over the couple's own
          location_lat/lng (what the public map reads). Seeded from stored coords
          or a forward-geocode of the venue text, then nudged by hand. */}
      <Dialog
        open={pinDraft !== null}
        role="dialog"
        closeOnBackdrop={!pinBusy}
        title={t("guest_page_editor.venue_pin_title")}
        onClose={() => {
          if (!pinBusy) setPinDraft(null);
        }}
        footer={
          <>
            <button
              type="button"
              className="btn-outline"
              disabled={pinBusy}
              onClick={() => setPinDraft(null)}
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              className="btn-primary"
              disabled={pinBusy || pinDraft?.lat == null || pinDraft?.lng == null}
              onClick={() => void saveVenuePin()}
            >
              {pinBusy ? t("common.saving") : t("common.save")}
            </button>
          </>
        }
      >
        <p className="mb-3 text-sm text-ink-600 dark:text-umber-200">
          {t("guest_page_editor.venue_pin_hint")}
        </p>
        {pinSeeding && (
          <p className="mb-2 inline-flex items-center gap-1.5 text-xs text-ink-400 dark:text-umber-300">
            <Loader2 size={13} className="animate-spin" aria-hidden />
            {t("guest_page_editor.venue_pin_locating")}
          </p>
        )}
        <Suspense
          fallback={
            <div className="flex h-[320px] items-center justify-center rounded-2xl border border-paper-300 dark:border-umber-700">
              <Loader2 size={20} className="animate-spin text-ink-400" aria-hidden />
            </div>
          }
        >
          {pinDraft && <VenueLocationPicker value={pinDraft} onChange={setPinDraft} />}
        </Suspense>
      </Dialog>
    </>
  );
}
