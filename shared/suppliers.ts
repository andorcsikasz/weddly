// Static suppliers directory contract. Backend curates the list (v1); the v2
// marketplace will swap this for a `suppliers` DB table with the same shape.

import { authoredLocale, type UiLocale } from "./locales";
import type { ListingPackage } from "./listing_packages";
import type { Currency } from "./currency";
import type { ListingVideo } from "./listing_videos";
import { isSentinelPick } from "./picks";
import type { VenueDetail } from "./venue";

// v2 taxonomy (July 2026): business types, not micro-services. Grouped below in
// SUPPLIER_GROUPS. `other` is retired from the UI but kept as a hidden legacy
// fallback so a stray row with a pre-v2 slug never crashes a category lookup.
export type SupplierCategory =
  // Planning
  | "wedding_planner"
  // Venue & stay
  | "venue"
  | "accommodation"
  | "tent_pavilion"
  // Food & drink
  | "catering"
  | "cake_dessert"
  | "bar_drinks"
  | "food_trucks"
  // Decor & flowers
  | "wedding_decor"
  | "florist"
  | "lighting"
  | "rental_equipment"
  // Media
  | "photography"
  | "videography"
  | "content_creator"
  | "photo_booth"
  // Entertainment
  | "dj"
  | "live_music"
  | "entertainment"
  | "mc_celebrant"
  | "celebrant"
  | "dance_lessons"
  | "sound_tech"
  // Fashion & beauty
  | "bridal_boutique"
  | "suit_formal"
  | "hair_makeup"
  | "nails"
  | "wedding_jewelry"
  // Paper goods & design
  | "invitation_graphics"
  // Transport
  | "transport"
  // Legacy, hidden from the UI
  | "other";

export type SupplierGroup =
  | "planning_rentals"
  | "venue_stay"
  | "food_drink"
  | "decor_flowers"
  | "media"
  | "entertainment"
  | "fashion_beauty"
  | "paper_design"
  | "transport";

/** The character of a venue — what kind of place it is (a castle, a boat, a
 *  restaurant…), independent of its `category` (which is always "venue" for
 *  these). Sourced from the curated directory's "jelleg" tag and normalised to
 *  this controlled list so it stays filterable + translatable rather than a
 *  free-text Hungarian string. Null on non-venue listings and on venues we
 *  haven't classified. Each value has a label under `suppliers.venue_style.*`
 *  in both locale files — keep those in sync when adding a value. */
export type VenueStyle =
  | "castle" // kastély
  | "manor" // kúria
  | "estate" // birtok, major, szabadidőfarm
  | "hotel" // hotel, kastélyszálló, szálloda, wellness
  | "resort" // resort
  | "guesthouse" // panzió, fogadó
  | "restaurant" // étterem, vendéglő, csárda, bisztró
  | "event_hall" // rendezvényterem, rendezvényház, rendezvényközpont
  | "boat" // hajó
  | "waterfront" // vízparti helyszín
  | "nature_park" // tájpark, szabadidőpark, puszta
  | "venue_with_stay"; // esküvőhelyszín szállással (form not otherwise specified)

export const VENUE_STYLES: VenueStyle[] = [
  "castle",
  "manor",
  "estate",
  "hotel",
  "resort",
  "guesthouse",
  "restaurant",
  "event_hall",
  "boat",
  "waterfront",
  "nature_park",
  "venue_with_stay",
];

export interface SupplierGroupDef {
  id: SupplierGroup;
  categories: SupplierCategory[];
}

/** Maps each supplier category onto a budget category so the supplier card
 *  can display the matching planned/actual figures from /app/budget. Some
 *  supplier categories don't have a dedicated budget bucket (lighting,
 *  entertainment, accommodation) — those fold into the nearest analogue
 *  rather than scattering them under "other". Keep both sides in sync when
 *  adding new categories. */
export const SUPPLIER_TO_BUDGET: Record<SupplierCategory, string> = {
  // Planner fees + equipment hire have no dedicated budget bucket — fold into "other".
  wedding_planner: "other",
  rental_equipment: "other",
  venue: "venue",
  accommodation: "accommodation",
  tent_pavilion: "venue",
  catering: "catering",
  cake_dessert: "cake_dessert",
  bar_drinks: "drinks",
  food_trucks: "catering",
  wedding_decor: "decor_floral",
  florist: "decor_floral",
  lighting: "decor_floral",
  photography: "photo_video",
  videography: "photo_video",
  content_creator: "photo_video",
  photo_booth: "photo_video",
  dj: "music_dj",
  live_music: "music_dj",
  entertainment: "music_dj",
  mc_celebrant: "music_dj",
  celebrant: "other",
  // The first-dance lessons are bought months before the day and have no music
  // budget line of their own — "other", same as the celebrant's fee.
  dance_lessons: "other",
  sound_tech: "music_dj",
  bridal_boutique: "attire",
  suit_formal: "attire",
  hair_makeup: "hair_makeup",
  nails: "hair_makeup",
  wedding_jewelry: "rings",
  invitation_graphics: "stationery",
  transport: "transport",
  other: "other",
};

/** Category labels for backend-only surfaces (transactional + outreach emails,
 *  admin notifications) that can't reach the frontend i18n tree. Keep in sync
 *  with the `suppliers.cat.*` blocks in frontend/src/locales/{hu,en}.ts. */
export const SUPPLIER_CATEGORY_LABEL_HU: Record<SupplierCategory, string> = {
  wedding_planner: "Esküvőszervező",
  rental_equipment: "Kölcsönzés & technika",
  venue: "Esküvői helyszín",
  accommodation: "Szállás",
  tent_pavilion: "Sátor & pavilon",
  catering: "Catering",
  cake_dessert: "Torta & desszert",
  bar_drinks: "Bár & koktél",
  food_trucks: "Food truck",
  wedding_decor: "Dekoráció",
  florist: "Virágkötő",
  lighting: "Világítás",
  photography: "Fotó",
  videography: "Videó",
  content_creator: "Tartalomkészítő",
  photo_booth: "Fotófülke",
  dj: "DJ",
  live_music: "Élőzene",
  entertainment: "Műsor & animáció",
  mc_celebrant: "Ceremóniamester",
  celebrant: "Szertartásvezető",
  dance_lessons: "Táncoktatás",
  sound_tech: "Hangtechnika",
  bridal_boutique: "Menyasszonyi ruha",
  suit_formal: "Öltöny & alkalmi",
  hair_makeup: "Smink & haj",
  nails: "Köröm",
  wedding_jewelry: "Ékszer",
  invitation_graphics: "Meghívó & esküvői grafika",
  transport: "Transzfer",
  other: "Egyéb",
};

/** English twin of SUPPLIER_CATEGORY_LABEL_HU. Needed the moment a backend
 *  surface addresses a vendor outside Hungary, e.g. the claim-invite campaign,
 *  which picks its language from the listing's country. */
export const SUPPLIER_CATEGORY_LABEL_EN: Record<SupplierCategory, string> = {
  wedding_planner: "Wedding planner",
  rental_equipment: "Rental & equipment",
  venue: "Wedding venue",
  accommodation: "Accommodation",
  tent_pavilion: "Tent & pavilion",
  catering: "Catering",
  cake_dessert: "Cakes & desserts",
  bar_drinks: "Bar & cocktails",
  food_trucks: "Food trucks",
  wedding_decor: "Wedding decor",
  florist: "Florist",
  lighting: "Lighting",
  photography: "Photography",
  videography: "Videography",
  content_creator: "Content creator",
  photo_booth: "Photo booth",
  dj: "DJ",
  live_music: "Live music",
  entertainment: "Entertainment",
  mc_celebrant: "Master of ceremonies",
  celebrant: "Celebrant",
  dance_lessons: "Dance lessons",
  sound_tech: "Sound & AV tech",
  bridal_boutique: "Bridal boutique",
  suit_formal: "Suit & formal wear",
  hair_makeup: "Hair & makeup",
  nails: "Nails",
  wedding_jewelry: "Wedding jewelry",
  invitation_graphics: "Invitation & wedding graphics",
  transport: "Wedding transport",
  other: "Other",
};

/** Category label in the recipient's language, falling back to the raw key for
 *  a custom/unknown category so a label never renders as "undefined". */
export function supplierCategoryLabel(category: string, locale: "hu" | "en"): string {
  const table = locale === "hu" ? SUPPLIER_CATEGORY_LABEL_HU : SUPPLIER_CATEGORY_LABEL_EN;
  return table[category as SupplierCategory] ?? category;
}

// Ordered chain — mirrors the recommended booking sequence. Planning &
// coordination leads: a full-service planner is hired first (they help pick the
// venue and every vendor after it). Then venue, food, decor, media,
// entertainment, personal style, paper, and transport. `other` is intentionally
// NOT in any group — it's a hidden legacy fallback, absent from every picker.
export const SUPPLIER_GROUPS: SupplierGroupDef[] = [
  { id: "planning_rentals", categories: ["wedding_planner"] },
  { id: "venue_stay", categories: ["venue", "accommodation", "tent_pavilion"] },
  { id: "food_drink", categories: ["catering", "cake_dessert", "bar_drinks", "food_trucks"] },
  { id: "decor_flowers", categories: ["wedding_decor", "florist", "lighting", "rental_equipment"] },
  { id: "media", categories: ["photography", "videography", "content_creator", "photo_booth"] },
  {
    id: "entertainment",
    categories: [
      "dj",
      "live_music",
      "entertainment",
      "mc_celebrant",
      "celebrant",
      "dance_lessons",
      "sound_tech",
    ],
  },
  {
    id: "fashion_beauty",
    categories: ["bridal_boutique", "suit_formal", "hair_makeup", "nails", "wedding_jewelry"],
  },
  { id: "paper_design", categories: ["invitation_graphics"] },
  { id: "transport", categories: ["transport"] },
];

/** Categories that exist in the taxonomy but must never mint a VENDOR account
 *  through a self-serve door.
 *
 *  A wedding planner is a different product relationship: they don't sell a
 *  service out of the catalog, they get invited into the couple's workspace and
 *  plan alongside them, on their own subscription and their own app shell. So
 *  `wedding_planner` stays a perfectly good DIRECTORY category (curated entries,
 *  community suggestions, the `/app/suppliers` chain, admin edits) while every
 *  funnel that ends in `users.role='vendor'` refuses it and points at
 *  `/planners` instead: signup, listing-claim, and the cold claim-invite
 *  campaign that hands out claim links.
 *
 *  This lives here, next to the taxonomy, because the rule is a property of the
 *  category — a copy of it in one route is exactly how a planner ends up in the
 *  vendor funnel through the door nobody patched. */
export const VENDOR_SELF_SERVE_BLOCKED_CATEGORIES: ReadonlySet<string> = new Set<string>([
  "wedding_planner",
]);

/** True when this category may NOT be self-registered / self-claimed as a vendor.
 *  Tolerates any string so callers can pass a raw DB column. */
export function isVendorSelfServeBlocked(category: string | null | undefined): boolean {
  return category != null && VENDOR_SELF_SERVE_BLOCKED_CATEGORIES.has(category);
}

/** What a guest-count range MEANS for a category, or null when the question is
 *  meaningless there.
 *
 *  - `seating`: the physical room. "How many people fit?" A venue, a block of
 *    rooms, a marquee. This is a hard ceiling a couple filters on.
 *  - `service`: throughput. "How many people can you serve?" A caterer, a bar,
 *    a rental stock of 200 chairs. Soft, and about the vendor's operation
 *    rather than a place, which is why it gets its own label.
 *
 *  Everyone else is null. A photographer, a florist, a jeweller and a celebrant
 *  have no guest capacity, so asking them for one is noise on the form and a
 *  step they can never honestly complete on the setup checklist. */
export type SupplierCapacityKind = "seating" | "service";

/** Per-category capacity rule. Exhaustive over `SupplierCategory` on purpose:
 *  adding a category to the union without deciding this is a compile error,
 *  which is the whole point of keeping the rule here instead of in a DB table.
 *  Prefer null when unsure. A missing field is invisible; a meaningless
 *  required one is not. */
export const SUPPLIER_CAPACITY_KIND: Record<SupplierCategory, SupplierCapacityKind | null> = {
  // Planning & rentals: a planner's headcount is the couple's, not theirs.
  // Rental stock, though, genuinely runs out at N guests.
  wedding_planner: null,
  rental_equipment: "service",
  // Venue & stay: the original and most literal case.
  venue: "seating",
  accommodation: "seating",
  tent_pavilion: "seating",
  // Food & drink: throughput, not floor area. Cake is deliberately null:
  // portions scale with the order, so a "max guests" there means nothing.
  catering: "service",
  cake_dessert: null,
  bar_drinks: "service",
  food_trucks: "service",
  // Decor, media, entertainment, fashion, paper, transport: no guest capacity.
  // A DJ's rig has an acoustic limit, but it isn't a number couples filter on
  // and it isn't what this field has ever meant, so it stays out.
  wedding_decor: null,
  florist: null,
  lighting: null,
  photography: null,
  videography: null,
  content_creator: null,
  photo_booth: null,
  dj: null,
  live_music: null,
  entertainment: null,
  mc_celebrant: null,
  celebrant: null,
  // A dance teacher's studio holds a couple and their wedding party, never the
  // guest list, so a "max guests" here would mean nothing.
  dance_lessons: null,
  sound_tech: null,
  bridal_boutique: null,
  suit_formal: null,
  hair_makeup: null,
  nails: null,
  wedding_jewelry: null,
  invitation_graphics: null,
  transport: null,
  other: null,
};

/** Capacity rule for a category slug, tolerant of the untyped strings that
 *  reach the UI (listing rows, the admin-editable DB taxonomy, legacy pre-v2
 *  slugs). An unknown slug resolves to null, so a category an admin adds in the
 *  taxonomy screen starts without the field rather than inheriting a guest
 *  count nobody chose for it. Give it one here when it earns one. */
export function capacityKindFor(category: string | null | undefined): SupplierCapacityKind | null {
  if (!category) return null;
  return SUPPLIER_CAPACITY_KIND[category as SupplierCategory] ?? null;
}

/** Should a public surface print this listing's guest capacity? Both halves in
 *  one place because every surface needs both: the category has to be one that
 *  HAS a capacity, and the listing has to have filled it in.
 *
 *  The category half is what makes hiding the editor field safe as a soft hide.
 *  Legacy rows kept their numbers, so without this a photographer who typed a
 *  guest count last month would keep publishing it with no way to take it
 *  down. */
export function showsCapacity(s: {
  category?: string | null;
  capacity_max?: number | null;
}): boolean {
  return capacityKindFor(s.category) != null && (s.capacity_max ?? 0) > 0;
}

/** Verbal vendors: booked for what they SAY, so the deciding question a couple
 *  has is which languages they can confidently run a wedding in. A celebrant
 *  (szertartásvezető) leads the ceremony; a master of ceremonies
 *  (ceremóniamester) hosts the reception. Both live here; any future spoken/host
 *  role (a toastmaster, a bilingual officiant) joins by flipping its flag.
 *
 *  Exhaustive over `SupplierCategory` on purpose, same as the capacity rule:
 *  adding a category without deciding this is a compile error. A photographer
 *  has no "spoken languages" to advertise, so asking is noise on the form. */
export const SUPPLIER_SPEAKS_LANGUAGES: Record<SupplierCategory, boolean> = {
  wedding_planner: false,
  rental_equipment: false,
  venue: false,
  accommodation: false,
  tent_pavilion: false,
  catering: false,
  cake_dessert: false,
  bar_drinks: false,
  food_trucks: false,
  wedding_decor: false,
  florist: false,
  lighting: false,
  photography: false,
  videography: false,
  content_creator: false,
  photo_booth: false,
  dj: false,
  live_music: false,
  entertainment: false,
  mc_celebrant: true,
  celebrant: true,
  // A dance teacher instructs in a language too, but they are booked for the
  // choreography, not for what they say on the day. Flip this if couples start
  // asking, it costs one line.
  dance_lessons: false,
  sound_tech: false,
  bridal_boutique: false,
  suit_formal: false,
  hair_makeup: false,
  nails: false,
  wedding_jewelry: false,
  invitation_graphics: false,
  transport: false,
  other: false,
};

/** Whether this category is a verbal/host vendor whose spoken languages matter.
 *  Tolerant of the untyped slugs that reach the UI (listing rows, admin-editable
 *  taxonomy). Unknown slug → false, so a new admin-added category starts without
 *  the field until it earns one here. */
export function speaksLanguages(category: string | null | undefined): boolean {
  if (!category) return false;
  return SUPPLIER_SPEAKS_LANGUAGES[category as SupplierCategory] ?? false;
}

/** Should a public surface print this listing's spoken languages? Both halves in
 *  one place (mirrors showsCapacity): the category has to be one where languages
 *  matter, and the listing has to have filled them in. */
export function showsSpokenLanguages(s: {
  category?: string | null;
  spoken_languages?: readonly string[] | null;
}): boolean {
  return speaksLanguages(s.category) && (s.spoken_languages?.length ?? 0) > 0;
}

/** Controlled list of languages a verbal vendor can offer, ISO 639-1 codes with
 *  per-locale display names. Kept here rather than the i18n tree so the list is
 *  one translatable source shared by the editor, the public page and any
 *  backend surface. Ordered by rough relevance to the HU + neighbouring markets,
 *  then the big Western-European languages. */
export interface LanguageOption {
  code: string;
  hu: string;
  en: string;
  es: string;
}
export const SPOKEN_LANGUAGE_OPTIONS: readonly LanguageOption[] = [
  { code: "hu", hu: "Magyar", en: "Hungarian", es: "Húngaro" },
  { code: "en", hu: "Angol", en: "English", es: "Inglés" },
  { code: "de", hu: "Német", en: "German", es: "Alemán" },
  { code: "ro", hu: "Román", en: "Romanian", es: "Rumano" },
  { code: "sk", hu: "Szlovák", en: "Slovak", es: "Eslovaco" },
  { code: "sr", hu: "Szerb", en: "Serbian", es: "Serbio" },
  { code: "hr", hu: "Horvát", en: "Croatian", es: "Croata" },
  { code: "uk", hu: "Ukrán", en: "Ukrainian", es: "Ucraniano" },
  { code: "ru", hu: "Orosz", en: "Russian", es: "Ruso" },
  { code: "fr", hu: "Francia", en: "French", es: "Francés" },
  { code: "it", hu: "Olasz", en: "Italian", es: "Italiano" },
  { code: "es", hu: "Spanyol", en: "Spanish", es: "Español" },
  { code: "he", hu: "Héber", en: "Hebrew", es: "Hebreo" },
];

const LANGUAGE_BY_CODE = new Map(SPOKEN_LANGUAGE_OPTIONS.map((l) => [l.code, l]));

/** ISO code → display name in the given locale; unknown code falls back to its
 *  uppercased code so a legacy value never renders blank. */
export function languageLabel(code: string, locale: UiLocale): string {
  const opt = LANGUAGE_BY_CODE.get(code);
  return opt ? opt[authoredLocale(locale)] : code.toUpperCase();
}

export function isKnownLanguage(code: string): boolean {
  return LANGUAGE_BY_CODE.has(code);
}

/** Parse the stored `spoken_languages` string (comma-separated ISO codes) into a
 *  clean, de-duplicated, known-only list preserving the controlled order. */
export function parseSpokenLanguages(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const set = new Set(
    raw
      .split(",")
      .map((c) => c.trim().toLowerCase())
      .filter((c) => isKnownLanguage(c)),
  );
  return SPOKEN_LANGUAGE_OPTIONS.filter((l) => set.has(l.code)).map((l) => l.code);
}

/** Serialise a list of language codes back to the stored form, or null when
 *  empty so the column stays clean. */
export function formatSpokenLanguages(codes: readonly string[]): string | null {
  const clean = parseSpokenLanguages(codes.join(","));
  return clean.length > 0 ? clean.join(",") : null;
}

/** Shape of a directory entry without the per-request overlay (votes). Used
 *  by the static curated list in `suppliers_data.ts` and by community mappers. */
export interface DirectorySupplierBase {
  id: string;
  name: string;
  /** Legal company name of a claimed (registered-vendor) listing, shown small
   *  under the brand `name` on the detail page. Only set when it differs from
   *  `name` is a frontend decision; the server sends the raw value. Null/absent
   *  on curated + community entries (no vendor account behind them). */
  company_name?: string | null;
  category: SupplierCategory;
  city: string;
  /** ISO 3166-1 alpha-2 country the supplier sits in (uppercase). Drives the
   *  country scoping in `/api/suppliers`: a couple only sees listings in the
   *  country their wedding is in (see `couples.country`). Curated venues derive
   *  this from their city/section in `suppliers_data.ts`; community submissions
   *  read the same ", XX" suffix off `city` and fall back to "HU". */
  country: string;
  blurb_hu: string;
  blurb_en: string;
  website: string;
  contact_email: string | null;
  /** Why this listing's `contact_email` must NOT be used yet. Null on almost
   *  every listing, and null is what "usable" means.
   *
   *  A flagged address is still STORED and still visible to an admin, because
   *  losing it would mean researching the business again. What it stops is the
   *  two ways an address gets used without a human looking at it first: the
   *  claim-invite campaign skips the listing entirely, and every couple-facing
   *  exit reports the listing as having no email, so nobody writes to it by
   *  hand either.
   *
   *  This exists because bulk-collected addresses are not uniformly good. Four
   *  Belmond hotels publish ONE global `help@belmond.com`; a state castle
   *  publishes the desk of its museum staff; and a bulk pass will sooner or
   *  later produce an address belonging to somebody else entirely. Mailing any
   *  of those a "claim your business profile" invite is at best noise and at
   *  worst a stranger's inbox. */
  contact_email_flag?: ContactEmailFlag | null;
  contact_phone: string | null;
  /** Second published number, when a business runs one line for the venue/hotel
   *  desk and another for events. `contact_phone` stays the one to call about a
   *  wedding; this is the alternative. Absent on almost every listing. Masked
   *  for anonymous visitors exactly like `contact_phone`. */
  contact_phone_alt?: string | null;
  /** Optional street address. Surfaces on the card under the city/category line. */
  address: string | null;
  /** Approximate seated-dinner capacity range. Null = not published. */
  capacity_min: number | null;
  capacity_max: number | null;
  /** ISO 639-1 codes a verbal vendor (celebrant / MC) confidently works in.
   *  Absent/empty on every other category and on curated/community entries.
   *  See {@link showsSpokenLanguages}. */
  spoken_languages?: string[] | null;
  /** What kind of venue this is (castle, boat, restaurant…). Refines the
   *  always-"venue" category. Null on non-venue listings and on venues we
   *  haven't classified yet. See {@link VenueStyle}. */
  venue_style: VenueStyle | null;
  /** WGS-84 coordinates for the map view. Null on community submissions
   *  (no geocode pipeline yet) and on curated entries we haven't placed. */
  lat: number | null;
  lng: number | null;
  /** "curated" = vetted entries from suppliers_data.ts; "community" =
   *  user-submitted; "claimed" = a registered vendor's OWN standalone listing
   *  (self-serve signup or admin convert-to-vendor). A `claimed` card is the
   *  "verified vendor" signal on the directory — the business itself is on
   *  Weddly, not an editorial/community entry. Note: a vendor who claimed a
   *  curated/community entry keeps that entry's `source` (the claim shows via
   *  `vendor_account_id`), so `source === "claimed"` is specifically the
   *  standalone self-serve card. */
  source: "curated" | "community" | "claimed";
  /** Distinguishes a vendor who self-listed ('self') from a couple who
   *  recommended a supplier ('user'). 'self' on `claimed` (registered) cards
   *  and on self-submitted community entries; always null on curated entries. */
  submitter_type: "user" | "self" | null;
  /** 1 = $, 5 = $$$$$. Null for entries that haven't been priced yet. */
  price_band: 1 | 2 | 3 | 4 | 5 | null;
  /**
   * This card's content was IMPORTED from the business's own profile on
   * another platform, rather than assembled by us from what they publish on
   * their own site. That is a different consent posture: they wrote that bio,
   * uploaded those photos and set that price for somebody else's directory.
   *
   * So until they claim the listing here, the public surfaces show a teaser —
   * one photo, no bio, no price, no phone (see `redactUnclaimedImport`). The
   * moment `vendor_account_id` is set they have accepted the profile and
   * everything shows.
   *
   * Absent/false on entries we built ourselves from public web data, which
   * are unaffected.
   */
  profile_imported?: boolean;
  /** When a vendor has claimed this listing (P2.C flow), the FK to their
   *  `vendor_accounts` row. Null on unclaimed curated + community entries.
   *  Frontend uses `vendor_account_id == null` AS the "is claimable?" test —
   *  no separate boolean to keep the contract small. */
  vendor_account_id: number | null;
  /** Public URL for the listing's hero image (e.g. `/uploads/listings/v3/hero.webp`).
   *  Null when the vendor hasn't uploaded one — card falls back to monogram
   *  avatar. Surfaces on the public `/api/suppliers` cards alongside the
   *  vendor-claim overlay. */
  hero_image_url: string | null;
  /** External photo gallery URLs for curated venues. Sourced at curation time
   *  from the venue's own website. Null on community submissions and on curated
   *  entries with no photo batch. hero_image_url is derived from [0] in the
   *  DIRECTORY map. */
  gallery_urls: string[] | null;
  /** Per-photo vertical focal point (object-position %, 0..100), keyed by the
   *  URL as it appears in `gallery_urls`. Only vendor-uploaded photos the
   *  vendor has actually dragged appear here; anything missing renders centred,
   *  which is what every image did before the control existed. Keyed by URL
   *  rather than index because the detail page tracks the enlarged photo by
   *  `src`, so the big slot and its thumbnail can share one lookup. */
  gallery_positions_y?: Record<string, number>;
}

/** Wire shape returned by `/api/suppliers`. Adds per-request vote info on top
 *  of the static fields, so the frontend can render score + the current
 *  user's own vote without a second round-trip.
 *
 *  **`contact_email`, `contact_phone` and `contact_phone_alt` are ALWAYS null
 *  here**, whoever is asking. The list is the whole catalogue in one response,
 *  so shipping contact details on it means one request hands over every
 *  vendor's mailbox and phone — which is exactly what it used to do, without a
 *  session and without a rate limit. A contact is fetched one listing at a time
 *  from `/api/suppliers/:id/contact`, which needs a session, spends from a
 *  per-user quota and is refused outright to anonymous callers. The two
 *  booleans below are what the list is allowed to say about contact: whether
 *  there is one, never what it is. */
export interface DirectorySupplier extends DirectorySupplierBase {
  /** This listing has an email address on file, so a message written through
   *  Weddly will reach it. The value itself is on NO object and no endpoint
   *  returns it: a vendor's mailbox is never shown to a user. This flag says a
   *  channel is deliverable, never what the address is. */
  has_contact_email: boolean;
  /** This listing publishes a phone number (either line). Same rule. */
  has_contact_phone: boolean;
  /** Net up/down score (sum of +1/-1 across all users). 0 when no one's voted. */
  votes_score: number;
  /** The logged-in user's own vote on this entry. 0 if anonymous or no vote yet. */
  user_vote: -1 | 0 | 1;
  /** The vendor has finished every step of their listing setup — the same
   *  checklist as their own completeness ring (`listingChecklistFor`), so the
   *  badge a couple sees and the % the vendor sees can never disagree.
   *
   *  This is what FILLS the verified check: a registered vendor whose listing
   *  is still missing photos or a price wears the badge as an outline. The
   *  business is really on Weddly either way, so the check is never withheld;
   *  the solid one just means "and the profile is finished".
   *
   *  Always `false` on unclaimed curated/community entries, which wear no
   *  badge at all — the vendor checklist has no meaning for them. */
  listing_complete: boolean;
  /** Published review count from `supplier_aggregates` (0 when the row hasn't
   *  been created yet). Drives VOTE_MIN_REVIEWS: the card's up/downvote widget
   *  stays hidden below that count. */
  reviews_count: number;
}

/** One entry in the `/api/suppliers` country picker: an ISO alpha-2 code and
 *  how many curated listings sit in it. Sorted by `count` desc server-side. */
export interface SupplierCountryCount {
  code: string;
  count: number;
}

// ─── Visit analytics ────────────────────────────────────────────────────────

/** Public-side telemetry events the admin directory aggregates.
 *
 *  `view` is a PROFILE OPEN: somebody landed on this supplier's own page
 *  (`/vendors/{id}` publicly, `/app/suppliers/{id}` as a couple). `impression`
 *  is the far cheaper signal of a card merely appearing in a directory list.
 *  The two used to share the `view` type, which made "views" mean "how many
 *  times the catalogue was loaded in this country": the same number for every
 *  supplier in it, and useless the moment we show it to the vendor. Splitting
 *  them is what lets `views_*` be quoted as "this many people opened your
 *  profile". Rows written before the split are `view` regardless, so lifetime
 *  counters carry some legacy impression noise; the trailing windows heal
 *  themselves. */
export type SupplierEventType = "view" | "impression" | "website_click" | "phone_click";

export interface SupplierEventInput {
  supplier_id: string;
  type: SupplierEventType;
}

/** Per-supplier counters surfaced in the admin directory list. Total and the
 *  two trailing windows are denormalised so the table renders without a
 *  client-side aggregation step. `last_event_at` is the most recent of any
 *  type — useful for spotting suppliers nobody's looked at in months. */
export interface SupplierAnalytics {
  views_total: number;
  views_30d: number;
  views_7d: number;
  /** Directory-list appearances (see `SupplierEventType`). Counted separately
   *  from views so a listing that nobody opens can't look popular. */
  impressions_total: number;
  impressions_30d: number;
  website_clicks_total: number;
  website_clicks_30d: number;
  phone_clicks_total: number;
  last_event_at: number | null;
}

/** One vendor in the public browse teaser (`/vendors/browse`). A deliberately
 *  thin, unauthenticated subset — just enough to render a photo card that links
 *  to the public profile. Every entry has a real photo (`hero_image_url`). */
export interface PublicShowcaseVendor {
  /** Directory id (curated slug, `c{N}` community, or `v{N}` claimed vendor) —
   *  routes straight to the public `/vendors/{id}` profile. */
  id: string;
  name: string;
  category: SupplierCategory;
  city: string;
  hero_image_url: string;
  /** ISO 3166-1 alpha-2, uppercase. Drives the teaser's country chips. */
  country: string;
  /** Registered Weddly vendor (`source === "claimed"`) — the same blue-check
   *  rule the in-app directory uses, so the badge means one thing everywhere. */
  verified: boolean;
  /** Listing setup finished — fills the check. See
   *  {@link DirectorySupplier.listing_complete}; same rule, same checklist. */
  listing_complete: boolean;
  /** Kilometres from the filtered town, rounded. Only set on entries in the
   *  `nearby` block, where "40 km away" is the fact that makes the card usable;
   *  absent on the in-town results, whose distance from themselves is noise. */
  distance_km?: number;
}
export interface PublicShowcaseCategory {
  category: SupplierCategory;
  vendors: PublicShowcaseVendor[];
}
/** Payload for the limited public browse page: a photos-only sample of the
 *  directory, capped per category, so couples get a taste and register to see
 *  the full directory. `total` is how many sample cards are returned. */
export interface PublicVendorShowcase {
  categories: PublicShowcaseCategory[];
  total: number;
  /** Every country present in the eligible sample, with its listing count,
   *  busiest first. Independent of the active `?country=` filter, so the chip
   *  row doesn't collapse to one chip once a country is picked. */
  countries: SupplierCountryCount[];
  /** The visitor's country from IP geo, or null when the lookup is unavailable
   *  (no MaxMind DB) or misses. Vendors here are ranked ahead of the rest;
   *  nothing is hidden because of it. */
  viewer_country: string | null;
  /**
   * Vendors just outside the filtered town, grouped the same way as
   * `categories` and carrying `distance_km` on every entry.
   *
   * Only populated when a `?city=` filter is active AND the town itself came
   * back with almost nothing (see NEARBY_TRIGGER). A one-card page is a dead
   * end: the honest answer to "photographers in Győr" when there is one is not
   * an empty page but "here is the one, and here is everything within an
   * hour's drive". Empty array whenever the trigger doesn't fire, so callers
   * never branch on null.
   */
  nearby: PublicShowcaseCategory[];
  /** The town the `nearby` distances are measured from, as the visitor typed
   *  it. Null when there is no nearby block. */
  nearby_origin: string | null;
}

// ───────────────────────── Public vendor search ─────────────────────────
// One typeahead over three things a visitor might type: a business name, a
// town, or a kind of vendor. Vendors and cities are matched server-side (it
// holds the data); CATEGORIES are matched on the client, because the category
// names live in the frontend locale tree in three languages and duplicating
// them here would drift. Both sides score with `searchScore` below, so the
// three kinds can be merged into one ranked list of three.

/** Below this many characters the typeahead stays quiet — one letter matches
 *  most of the directory and reads as noise. */
export const VENDOR_SEARCH_MIN_CHARS = 2;
/** How many suggestions the visitor is offered. Three is the whole point: a
 *  short, decidable list rather than a results page in a dropdown. */
export const VENDOR_SEARCH_LIMIT = 3;

/** Lowercase and strip diacritics so "fotos" finds "Fotós" and "wien" finds
 *  "Wien". NFD splits an accented char into base + combining mark; the range
 *  below is the combining-marks block. */
export function foldForSearch(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

/** How well `label` answers `foldedQuery` (already folded by the caller).
 *  0 means no match. The tiers are deliberately far apart so a whole-word hit
 *  always outranks a mid-word one, whatever kind of thing it is. */
export function searchScore(label: string, foldedQuery: string): number {
  if (foldedQuery.length === 0) return 0;
  const l = foldForSearch(label);
  if (l === foldedQuery) return 100;
  if (l.startsWith(foldedQuery)) return 70;
  // Any word in the label starting with the query: "zene" finds "Élő zene".
  if (l.split(/[\s&,/-]+/).some((w) => w.startsWith(foldedQuery))) return 55;
  if (l.includes(foldedQuery)) return 35;
  return 0;
}

/** `searchScore` for a CATEGORY label, which also accepts the query running
 *  past the label: a visitor types what they want ("fotós", "videós",
 *  "Fotografin"), and the category is named after the service ("Fotó",
 *  "Videó", "Fotografie"). Only a label word of 4+ letters can match this way,
 *  so a short label like "DJ" never swallows unrelated words. Ranked below
 *  every forward match, since it is the looser reading. */
export function categorySearchScore(label: string, foldedQuery: string): number {
  const forward = searchScore(label, foldedQuery);
  if (forward > 0) return forward;
  const words = foldForSearch(label).split(/[\s&,/-]+/);
  return words.some((w) => w.length >= 4 && foldedQuery.startsWith(w)) ? 30 : 0;
}

/** Ranking nudge for a typeahead hit inside the country the visitor already
 *  has selected. Big enough to lift an in-country prefix match over a foreign
 *  one, small enough that a foreign EXACT name still wins. */
export const SEARCH_ACTIVE_COUNTRY_BONUS = 25;

/** A city string may carry the curated ", XX" country suffix ("Wien, AT").
 *  That suffix is a storage detail — never show it, never search it. */
export function cityDisplayName(city: string): string {
  return city.replace(/,\s*[A-Za-z]{2}\s*$/, "").trim();
}

// ─── Directory twins ────────────────────────────────────────────────────────
//
// A couple can record a vendor as a private entry (`couple_suppliers`, the
// "Saját" cards) from three places: the DIY modal on /app/suppliers, the venue
// picker in the guest-page editor, and the vendor pipeline on /app/planning.
// None of them looked at the directory first, so typing a name that is already
// listed produced two cards for one business: the couple's private copy sitting
// beside the real listing, with none of its photos, address, contact details or
// reviews. The helpers below are the shared "is this already on Weddly?"
// question all three forms now ask before they create a row.
//
// What "use the listed one instead" DOES differs per surface, which is why the
// adopt action is a callback rather than something these helpers perform: the
// DIY modal and the planning pipeline record a category pick, while the
// guest-page editor also copies the listing's address, phone and map pin onto
// the couple, because that is what its venue block renders.

/** Below this many characters we don't go looking for a twin — "DJ" or "Zsu"
 *  matches a large slice of the directory and every suggestion would be noise. */
export const SUPPLIER_TWIN_MIN_CHARS = 3;
/** A non-exact (prefix / contained) hit needs a longer query still: "kastely"
 *  is contained in dozens of venue names and means nothing on its own.
 *  Exported so a server-side loose match (`findVisibleDirectoryMatch`) uses
 *  the same threshold rather than a second hand-picked number. */
export const TWIN_LOOSE_MIN_CHARS = 6;

/** Legal forms couples type or omit at random. Dropped before comparing so
 *  "Hertelendy Kastély Kft." is the same place as "Hertelendy Kastély". Only
 *  unambiguous ones are listed: "co", "as" and "kg" are also ordinary words. */
const NAME_LEGAL_FORM = /\b(kft|bt|zrt|nyrt|kkt|gmbh|sro|ltd|llc|inc)\b/g;

/** Fold a business name down to what two people would agree is "the same name":
 *  no diacritics, no case, no legal form, no punctuation, single spaces. */
export function foldSupplierName(s: string): string {
  return foldForSearch(s)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(NAME_LEGAL_FORM, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when two names denote the same business under `foldSupplierName`. */
export function isSameSupplierName(a: string, b: string): boolean {
  const folded = foldSupplierName(a);
  return folded.length > 0 && folded === foldSupplierName(b);
}

/** A directory entry that looks like the vendor the couple is typing in. */
export interface SupplierTwin<T> {
  supplier: T;
  /** The names fold to the same string — certainly the same business, so the
   *  form steers to it rather than merely offering it. */
  exact: boolean;
}

/** The minimum a candidate needs for `findSupplierTwins`. Kept structural
 *  rather than `DirectorySupplier` so a page can pass its own row shape. */
export interface TwinCandidate {
  id: string;
  name: string;
  category: SupplierCategory;
}

/** Directory entries that look like the business `name` describes, best first.
 *
 *  `category` narrows the search — a venue is compared against venues. Cross-
 *  category hits are still returned, but only on an exact name match, because
 *  a couple filing "Hertelendy Kastély" under Catering has mis-categorised the
 *  same place rather than found a second one. */
export function findSupplierTwins<T extends TwinCandidate>(
  name: string,
  category: SupplierCategory | null,
  directory: readonly T[],
  limit = 4,
): SupplierTwin<T>[] {
  const q = foldSupplierName(name);
  if (q.length < SUPPLIER_TWIN_MIN_CHARS) return [];
  const scored: { twin: SupplierTwin<T>; score: number }[] = [];
  for (const s of directory) {
    const c = foldSupplierName(s.name);
    if (!c) continue;
    const sameCategory = category === null || s.category === category;
    if (c === q) {
      scored.push({ twin: { supplier: s, exact: true }, score: sameCategory ? 100 : 90 });
      continue;
    }
    // Everything below is a guess, so it applies only inside the category the
    // couple chose, and only to a query long enough to mean something.
    if (!sameCategory || q.length < TWIN_LOOSE_MIN_CHARS) continue;
    if (c.startsWith(q) || q.startsWith(c)) {
      scored.push({ twin: { supplier: s, exact: false }, score: 70 });
    } else if (` ${c} `.includes(` ${q} `)) {
      scored.push({ twin: { supplier: s, exact: false }, score: 50 });
    }
  }
  scored.sort(
    (a, b) => b.score - a.score || a.twin.supplier.name.localeCompare(b.twin.supplier.name),
  );
  return scored.slice(0, limit).map((r) => r.twin);
}

/** The minimum a row needs to be placed against a country scope. Structural
 *  (not `DirectorySupplier`) so the couple's own DIY rows, which carry no
 *  country at all, can go through the same call. */
export interface CountryScopeCandidate {
  source: string;
  country?: string;
}

/** True when this row is only in the payload because it is VERIFIED, and the
 *  country being browsed is not its own.
 *
 *  The directory deliberately leaves claimed listings out of the server's
 *  country scope so a registered vendor stays reachable. That exemption has to
 *  be visible on the client, or the exception becomes the page: a couple
 *  planning in Italy reported the vendor list "actually shows vendors in
 *  Hungary", and they were right — in any category Italy has nothing in, every
 *  registered Hungarian vendor was the whole result set. Sorting them last
 *  fixes nothing when there is nothing above them.
 *
 *  A DIY row (`source: "self"`) is the couple's own and never out of scope. A
 *  null scope ("all countries") puts nothing out of scope. */
export function isOutOfCountryScope(
  s: CountryScopeCandidate,
  countryScope: string | null,
): boolean {
  if (countryScope === null) return false;
  if (s.source === "self") return false;
  return s.country !== undefined && s.country !== countryScope;
}

/** Split directory rows into what belongs to the browsed country and what is
 *  only riding along verified. Order is preserved inside each half, so a caller
 *  that already sorted keeps its ranking.
 *
 *  Exists so "an out-of-country vendor is not a result" is ONE rule rather than
 *  a predicate re-derived at each of the grid, the map, the counts and the
 *  town autocomplete — the four places it drifted apart before. */
export function partitionByCountryScope<T extends CountryScopeCandidate>(
  rows: readonly T[],
  countryScope: string | null,
): { inScope: T[]; outOfScope: T[] } {
  const inScope: T[] = [];
  const outOfScope: T[] = [];
  for (const s of rows) (isOutOfCountryScope(s, countryScope) ? outOfScope : inScope).push(s);
  return { inScope, outOfScope };
}

/** The minimum a row needs to be matched against the couple's pick for its
 *  category. Structural (not `DirectorySupplier`) so the couple's own private
 *  rows, a different shape entirely, go through the same call. */
export interface SettledCandidate {
  source: string;
  category: SupplierCategory;
  id: string;
  /** A private row BOUND to a directory listing holds its pick under the
   *  LISTING's id, never its own — that binding is the whole point. Absent on
   *  directory rows. */
  listing_id?: string | null;
}

/** The id this row would be picked under. One function because "a bound row
 *  answers to its listing" is a rule the card, the grid and the collapse below
 *  all have to agree on. */
export function pickIdentityOf(s: SettledCandidate): string {
  return s.source === "self" ? (s.listing_id ?? s.id) : s.id;
}

/** Drop the rest of the trade in every category the couple has already settled:
 *  once a venue is booked, 289 more venues are noise, not choice.
 *
 *  A SENTINEL pick ("nem kell" / "magam szervezem") settles a category HARDER
 *  than a booking does, so it collapses that category to NOTHING. A couple who
 *  has said they need no tent has less use for ten tent hires than a couple who
 *  booked a venue has for ten more venues. This used to leave sentinels alone,
 *  on the grounds that emptying a category leaves nothing standing in its
 *  place. The answer to that is to put something there, not to keep asking a
 *  couple to scroll past a trade they have ruled out. **A caller therefore owes the
 *  emptied category a line of copy**, or an unexplained blank grid reads as a
 *  broken directory.
 *
 *  The one limit that survives is about REAL picks only: a category collapses
 *  to its chosen card only when that card SURVIVED the other filters and is in
 *  `rows`. Otherwise a city chip or a price band the pick doesn't match would
 *  blank the category out, and the couple would have no way to read that as a
 *  filter rather than as an empty directory. A sentinel has no card to survive
 *  anything, so it is never subject to it.
 *
 *  Order is preserved, so a caller that already sorted keeps its ranking. */
export function collapseSettledCategories<T extends SettledCandidate>(
  rows: readonly T[],
  selection: Readonly<Partial<Record<SupplierCategory, string>>>,
): T[] {
  const settled = new Set<SupplierCategory>();
  const declined = new Set<SupplierCategory>();
  for (const s of rows) {
    const pick = selection[s.category];
    if (!pick) continue;
    if (isSentinelPick(pick)) {
      declined.add(s.category);
      continue;
    }
    if (pickIdentityOf(s) === pick) settled.add(s.category);
  }
  if (settled.size === 0 && declined.size === 0) return [...rows];
  // A vendor the couple created themselves is never collapsed away: they typed
  // it in precisely because it is a second business in a trade they already
  // have a pick in, and hiding it behind that pick reads as the entry vanishing.
  return rows.filter(
    (s) =>
      s.source === "self" ||
      (!declined.has(s.category) &&
        (!settled.has(s.category) || pickIdentityOf(s) === selection[s.category])),
  );
}

/** One row in the typeahead. `kind` decides where picking it goes:
 *  vendor → /vendors/{id}, city → /vendors/browse?city={label},
 *  category → /vendors/browse?category={category}. */
export interface PublicVendorSuggestion {
  kind: "vendor" | "city" | "category";
  /** Ranking value from `searchScore` plus per-kind nudges. Client-side
   *  category hits are scored with the same function and merged on this. */
  score: number;
  /** Vendor name, city name, or (client-side) the localized category label. */
  label: string;
  /** Directory id — vendor hits only. */
  id?: string;
  /** Vendor hits: the vendor's category, for the context line. Category hits:
   *  the category itself. */
  category?: SupplierCategory;
  /** Vendor hits: the vendor's city, for the context line. */
  city?: string;
  /** City + category hits: how many photographed listings sit behind it. */
  count?: number;
  /** City hits only: the ISO alpha-2 the town resolves to. Lets a city pick
   *  set the browse page's country filter to match instead of leaving it on
   *  whatever the visitor had before — without this a search for a town in
   *  another country landed the visitor on the right city with the wrong
   *  country still selected, silently filtering the town right back out. */
  country?: string;
}

/** GET /api/public/vendor-search?q= — vendor + city hits, plus the category
 *  census the client needs to match category names in its own language. */
export interface PublicVendorSearchResult {
  /** Vendor and city hits only, best first. Never longer than
   *  `VENDOR_SEARCH_LIMIT` (the client still has categories to merge in). */
  suggestions: PublicVendorSuggestion[];
  /** Every category with at least one browsable (photographed) listing.
   *  Query-independent — it's the set the client scores against. */
  categories: { category: SupplierCategory; count: number }[];
}

/** Admin directory row — curated + community merged into one shape. For
 *  community rows, `id` is the public string id (`c{N}`) and `community_id`
 *  is the numeric DB id (so the admin page can deep-link into the existing
 *  moderation actions). Curated rows have `community_id = null` and the
 *  status is always `"active"`. */
export interface SupplierDirectoryAdminRow {
  id: string;
  community_id: number | null;
  source: "curated" | "community";
  name: string;
  category: SupplierCategory;
  city: string;
  address: string | null;
  website: string;
  contact_email: string | null;
  /** Set when the address is held back from use; see the field of the same name
   *  on `DirectorySupplierBase`. The admin table is the ONE surface that shows
   *  both the address and the reason, because it is the surface that fixes it. */
  contact_email_flag: ContactEmailFlag | null;
  contact_phone: string | null;
  price_band: 1 | 2 | 3 | 4 | 5 | null;
  status: "active" | "pending" | "awaiting_review" | "hidden";
  submitter_email: string | null;
  /** Set when a verified VISITOR (no account) submitted the row — their real
   *  address. `submitter_email` is the reserved system user on those rows, so
   *  this is the only field that answers "who suggested this?". Also the flag
   *  for "there is no account here", which is why the purge-submitter action
   *  is refused on these rows. */
  submitter_visitor_email: string | null;
  /** Who put this row here: `null` = curated (admin-maintained, code-resident),
   *  `"self"` = a vendor submitted their own business, `"user"` = a couple
   *  recommended it. Lets the admin catalog show "admin vs self-uploaded". */
  submitter_type: "self" | "user" | null;
  /** Last time the submitter's Weddly account was active. Null for curated
   *  rows and for submitters never stamped yet. */
  submitter_last_seen_at: number | null;
  created_at: number | null;
  /** Current card hero (vendor upload or website auto-fill), overlaid from the
   *  `listings` table. Null = the card falls back to the category-icon avatar. */
  hero_image_url: string | null;
  analytics: SupplierAnalytics;
}

/** Query parameters accepted by the admin directory list + CSV export. All
 *  optional; missing fields mean "no filter on this dimension". `from`/`to`
 *  are Unix-ms window boundaries; analytics counters inside the response
 *  remain total/30d/7d regardless (the date filter narrows the row set, not
 *  the metric windows). */
export interface AdminDirectoryFilters {
  source?: "curated" | "community" | "all";
  /** LEGACY single-select contact filter, superseded by `gaps`. Still parsed so
   *  a bookmarked list URL or an old CSV export link keeps working; the server
   *  folds `contact=no_email` into `gaps: ["no_email"]` and nothing downstream
   *  reads this field. Do not add values here: add a `DirectoryGap` instead. */
  contact?: "all" | "no_email";
  /** What a listing is MISSING. Independent toggles rather than one dropdown,
   *  because the question an admin actually has is a combination ("no email and
   *  no phone" is the truly unreachable set), and because a gap hidden inside a
   *  select labelled "Kapcsolat" is a gap nobody finds. AND-ed: every listed gap
   *  must be present on the row. */
  gaps?: DirectoryGap[];
  status?: "active" | "pending" | "awaiting_review" | "hidden" | "all";
  category?: SupplierCategory | "all";
  city?: string;
  q?: string;
  min_views?: number;
  from?: number | null;
  to?: number | null;
}

/** Why an address is held back from use. Two reasons, because they call for
 *  two different actions from whoever reviews the queue:
 *
 *   • `generic`     the address is real but does not reach THIS listing's owner:
 *                   a group help desk, a chain's head office, a museum's staff
 *                   address. The fix is finding the property's own address, or
 *                   accepting that it has none.
 *   • `unverified`  the address may not belong to this business at all: a
 *                   domain that does not match the brand, a local part that
 *                   looks mistyped. The fix is checking it against the site.
 */
export const CONTACT_EMAIL_FLAGS = ["generic", "unverified"] as const;

export type ContactEmailFlag = (typeof CONTACT_EMAIL_FLAGS)[number];

/** The four holes worth filtering a catalogue of 1000 businesses by, each one
 *  the reason some flow cannot run:
 *
 *   • `no_email`   nothing outbound can reach it. The claim-invite campaign
 *                  mails `contact_email`, so a listing without one can never be
 *                  offered to its owner and has to be chased by hand. Whole
 *                  scraped batches arrive this way (Google Maps publishes a
 *                  phone and a website, never an address).
 *   • `no_phone`   with no email either, the row is unreachable outright.
 *   • `no_website` no hero can ever be auto-fetched (the refetch button reads
 *                  the site), and there is nothing for a couple to click.
 *   • `no_hero`    the card renders as an empty grey tile in the directory,
 *                  which is the single most visible quality problem a couple
 *                  meets.
 *   • `flagged_email` it HAS an address, but one held back from use pending a
 *                  human check (see `contact_email_flag`). A gap in reachability
 *                  terms: nothing may write to it, so the business is as
 *                  unreachable as one with no address, and this is the queue
 *                  for fixing that.
 */
export const DIRECTORY_GAPS = [
  "no_email",
  "no_phone",
  "no_website",
  "no_hero",
  "flagged_email",
] as const;

export type DirectoryGap = (typeof DIRECTORY_GAPS)[number];

/** Facet counts returned beside the rows.
 *
 *  Each gap count is measured against the rows matching every OTHER active
 *  filter but NO gap toggle, so a chip always answers "how many would this give
 *  me" rather than "how many are left after I already applied it". Without that
 *  rule the counts collapse to the result total the moment one is on, and a
 *  number that only ever agrees with itself is worse than no number. */
export interface AdminDirectoryFacets {
  /** Rows matching the non-gap filters: the denominator the gap counts are of. */
  base_total: number;
  gaps: Record<DirectoryGap, number>;
}

/** `GET /api/admin/suppliers/directory`. */
export interface AdminDirectoryListResponse {
  suppliers: SupplierDirectoryAdminRow[];
  facets: AdminDirectoryFacets;
  /** Listing ids under a standing removal request from the business itself.
   *  Separate from the row's own hidden status on purpose: both render as
   *  "not on the site", and the difference is exactly what an admin needs to
   *  see before clicking unhide. A hide is our call; this is theirs. */
  removal_requested: string[];
}

/** `POST /api/admin/suppliers/removal-request`. How the business told us. */
export type VendorRemovalVia = "email" | "feedback" | "phone" | "other";

export interface VendorRemovalRequestInput {
  listing_id: string;
  /** Overrides the listing's own contact_email when the owner wrote from a
   *  different address than the one on the card. */
  email?: string;
  via: VendorRemovalVia;
  note?: string;
}

// ─── Supplier detail page (admin-only v1) ───────────────────────────────────
//
// Reviews, Q&A comments and booking inquiries that hang off the supplier
// detail page. v1 is admin-only on the write side; Phase 3 flips to couple
// authors with an engagement-proof gate (must have couple_picks or
// couple_supplier_costs row for the supplier). See schema.sql for the table
// shapes and the 5-agent debate doc for the design rationale.

/** Hardcoded review tag vocabulary. Controlled list, not an admin-managed
 *  taxonomy — adding a tag is a 4-line code change (constant + HU key + EN
 *  key + test) which is cheaper than a CRUD interface for a list that moves
 *  ~once a quarter. Couples pick max 5 tags per review. */
export const SUPPLIER_REVIEW_TAGS = [
  "parking",
  "accessible",
  "english_speaking",
  "flexible",
  "value",
  "responsive",
  "punctual",
  "pet_friendly",
  "kid_friendly",
  "outdoor_space",
  "vegan_options",
  "kosher",
  "halal",
  "professional",
  "friendly",
  "reliable",
  "experienced",
  "attentive",
  "creative",
] as const;
export type SupplierReviewTag = (typeof SUPPLIER_REVIEW_TAGS)[number];
export const MAX_REVIEW_TAGS = 5;

/** Length bounds for a couple's free-text ("+1") review tag. Short by design —
 *  a tag is a chip, not a sentence; the review body is where prose goes. */
export const CUSTOM_REVIEW_TAG_MIN_CHARS = 2;
export const CUSTOM_REVIEW_TAG_MAX_CHARS = 24;

const KNOWN_REVIEW_TAG_SET: ReadonlySet<string> = new Set(SUPPLIER_REVIEW_TAGS);

/** True when `tag` is a member of the controlled vocabulary (so it has an i18n
 *  label and may feed the aggregate top-tags). A free-text tag is anything else. */
export function isKnownReviewTag(tag: string): tag is SupplierReviewTag {
  return KNOWN_REVIEW_TAG_SET.has(tag);
}

/** Validate + canonicalise a free-text review tag. Returns the cleaned tag, or
 *  null when it fails the shape rules (too short/long, or characters we don't
 *  allow in a chip). Trims, collapses inner whitespace, and folds onto the
 *  controlled vocabulary when the typed text is really the same word — so a
 *  typed "Professional" or "english speaking" dedups against the existing chip
 *  instead of living as a look-alike custom tag. The returned value is either a
 *  SupplierReviewTag (folded) or arbitrary user text; callers must render it via
 *  reviewTagLabel, never straight through i18n. */
export function normaliseCustomReviewTag(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/\s+/gu, " ").trim();
  if (cleaned.length < CUSTOM_REVIEW_TAG_MIN_CHARS) return null;
  if (cleaned.length > CUSTOM_REVIEW_TAG_MAX_CHARS) return null;
  // Letters (any script, so HU accents pass), digits, spaces, and a small set of
  // in-word separators only. Keeps out newlines, angle brackets, emoji spam.
  if (!/^[\p{L}\p{N} '&/-]+$/u.test(cleaned)) return null;
  const canonical = cleaned.toLowerCase().replace(/[\s-]+/gu, "_");
  return isKnownReviewTag(canonical) ? canonical : cleaned;
}

/** Validate a whole tag payload (known + free-text mixed), deduped
 *  case-insensitively and capped at MAX_REVIEW_TAGS. Returns the canonical list,
 *  or throws the offending entry via `onInvalid` (the write path 400s; a lenient
 *  read path passes a no-op that drops it). Shared by backend route + domain. */
export function normaliseReviewTags(
  raw: unknown,
  onInvalid: (entry: unknown) => void = () => {},
): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const tag =
      typeof entry === "string"
        ? isKnownReviewTag(entry)
          ? entry
          : normaliseCustomReviewTag(entry)
        : null;
    if (tag === null) {
      onInvalid(entry);
      continue;
    }
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= MAX_REVIEW_TAGS) break;
  }
  return out;
}

/** Service-quality tags relevant to EVERY vendor, whatever they sell: how they
 *  are to work with. Appended after each category's specific tags. Ten of them,
 *  so even a category with no specific tags still offers ≥10 suggestions while
 *  the couple picks at most MAX_REVIEW_TAGS. */
const UNIVERSAL_REVIEW_TAGS: readonly SupplierReviewTag[] = [
  "english_speaking",
  "professional",
  "friendly",
  "responsive",
  "punctual",
  "flexible",
  "reliable",
  "experienced",
  "attentive",
  "value",
];

/** Review-tag suggestions shown per supplier category, so a couple rating a
 *  venue sees "parking / accessible / garden" and one rating a caterer sees
 *  "vegan / kosher / halal" instead of the whole generic list. Category-specific
 *  tags come first, then the universal service tags; `other` shows the full
 *  vocabulary. Every value is still a member of SUPPLIER_REVIEW_TAGS, so the
 *  backend validation is unchanged; this only curates what's SUGGESTED. */
export const REVIEW_TAGS_BY_CATEGORY: Record<SupplierCategory, readonly SupplierReviewTag[]> = {
  wedding_planner: ["creative", ...UNIVERSAL_REVIEW_TAGS],
  venue: [
    "parking",
    "accessible",
    "outdoor_space",
    "pet_friendly",
    "kid_friendly",
    ...UNIVERSAL_REVIEW_TAGS,
  ],
  accommodation: [
    "parking",
    "accessible",
    "outdoor_space",
    "pet_friendly",
    "kid_friendly",
    ...UNIVERSAL_REVIEW_TAGS,
  ],
  tent_pavilion: ["outdoor_space", "accessible", "parking", ...UNIVERSAL_REVIEW_TAGS],
  catering: ["vegan_options", "kosher", "halal", "kid_friendly", ...UNIVERSAL_REVIEW_TAGS],
  cake_dessert: ["vegan_options", "kosher", "halal", "creative", ...UNIVERSAL_REVIEW_TAGS],
  bar_drinks: ["vegan_options", "creative", ...UNIVERSAL_REVIEW_TAGS],
  food_trucks: ["vegan_options", "kosher", "halal", "kid_friendly", ...UNIVERSAL_REVIEW_TAGS],
  wedding_decor: ["creative", ...UNIVERSAL_REVIEW_TAGS],
  florist: ["creative", ...UNIVERSAL_REVIEW_TAGS],
  lighting: ["creative", ...UNIVERSAL_REVIEW_TAGS],
  photography: ["creative", ...UNIVERSAL_REVIEW_TAGS],
  videography: ["creative", ...UNIVERSAL_REVIEW_TAGS],
  content_creator: ["creative", ...UNIVERSAL_REVIEW_TAGS],
  photo_booth: ["kid_friendly", "creative", ...UNIVERSAL_REVIEW_TAGS],
  dj: ["creative", ...UNIVERSAL_REVIEW_TAGS],
  live_music: ["creative", ...UNIVERSAL_REVIEW_TAGS],
  entertainment: ["kid_friendly", "outdoor_space", "creative", ...UNIVERSAL_REVIEW_TAGS],
  mc_celebrant: ["creative", ...UNIVERSAL_REVIEW_TAGS],
  celebrant: ["creative", ...UNIVERSAL_REVIEW_TAGS],
  dance_lessons: ["creative", ...UNIVERSAL_REVIEW_TAGS],
  sound_tech: [...UNIVERSAL_REVIEW_TAGS],
  bridal_boutique: ["creative", ...UNIVERSAL_REVIEW_TAGS],
  suit_formal: ["creative", ...UNIVERSAL_REVIEW_TAGS],
  hair_makeup: ["creative", ...UNIVERSAL_REVIEW_TAGS],
  nails: ["creative", ...UNIVERSAL_REVIEW_TAGS],
  wedding_jewelry: ["creative", ...UNIVERSAL_REVIEW_TAGS],
  invitation_graphics: ["creative", ...UNIVERSAL_REVIEW_TAGS],
  rental_equipment: [...UNIVERSAL_REVIEW_TAGS],
  transport: ["accessible", "kid_friendly", "pet_friendly", ...UNIVERSAL_REVIEW_TAGS],
  other: [...SUPPLIER_REVIEW_TAGS],
};

/** Relevant review-tag suggestions for a category, falling back to the full
 *  vocabulary for any unknown value. */
export function reviewTagsForCategory(category: SupplierCategory): readonly SupplierReviewTag[] {
  return REVIEW_TAGS_BY_CATEGORY[category] ?? SUPPLIER_REVIEW_TAGS;
}
export const REVIEW_BODY_MAX_CHARS = 4000;
export const COMMENT_BODY_MAX_CHARS = 1500;
/** Cap for the optional "what you got for the price" note on a review — short
 *  by design (it's a caption next to a figure, not prose). */
export const REVIEW_AMOUNT_NOTE_MAX_CHARS = 80;
/** Sanity ceiling on the optional paid amount (whole currency units). Guards a
 *  fat-fingered figure from becoming a wild outlier; ~1 billion covers any real
 *  wedding line item in any supported currency. */
export const REVIEW_AMOUNT_MAX = 1_000_000_000;
/** A listing's community up/downvote widget stays hidden until it has this
 *  many published reviews — below that a handful of votes reads as a verdict
 *  on a business nobody has actually reviewed yet. */
export const VOTE_MIN_REVIEWS = 20;

export type CommentVisibility = "admin_internal" | "public" | "vendor_only";
export type BookingStatus =
  | "requested"
  | "vendor_seen"
  | "confirmed"
  | "declined"
  | "cancelled"
  | "expired";

/** A review on a supplier. `author.displayName` is pre-resolved server-side:
 *  - admin authors (couple_id null) render as "Weddly editors"
 *  - couple authors render as the couple's display name (or anonymised when
 *    the privacy setting requires) */
export interface SupplierReview {
  id: number;
  supplier_id: string;
  rating: 1 | 2 | 3 | 4 | 5;
  body: string | null;
  /** Controlled-vocabulary tags AND couples' free-text ("+1") tags, mixed. A
   *  known member has an i18n label; a free-text entry renders verbatim. Always
   *  render via `reviewTagLabel`, never `t("suppliers.reviewTags.<tag>")`. */
  tags: string[];
  /** Optional "what it cost": a whole-unit integer amount in `amount_currency`,
   *  captured at write time so it reads unambiguously for any later viewer. Both
   *  null when the reviewer didn't share a price. */
  amount_paid: number | null;
  amount_currency: string | null;
  /** Optional short caption for what the amount bought ("full day + album"). */
  amount_note: string | null;
  published: boolean;
  /** True when the review is authored by an admin under the "Weddly editors"
   *  voice (couple_id null, author_kind 'admin'). Drives the editorial badge. */
  editorial: boolean;
  /** True when the author had engagement proof at write time (a couple with a
   *  cost-plan row or category pick for this supplier). Drives the "Verified"
   *  badge. Since reviews opened to any verified email, `!editorial` no longer
   *  implies verified — an open community/visitor review has verified=false. */
  verified: boolean;
  /** True when the requesting viewer authored this review — drives the
   *  couple-side edit/delete affordance. Optional: absent on write responses. */
  own?: boolean;
  author: {
    display_name: string;
  };
  created_at: number;
  updated_at: number;
}

export interface CreateReviewBody {
  rating: number;
  body?: string | null;
  tags?: string[];
  /** Optional paid amount (whole units of `amount_currency`). */
  amount_paid?: number | null;
  /** ISO code the amount is in; defaults server-side from the reviewer's
   *  locale/couple when omitted. */
  amount_currency?: string | null;
  /** Optional short "what you got for the price" caption. */
  amount_note?: string | null;
  published?: boolean;
  /** Admin only, and the only way an admin gets to write in Weddly's voice
   *  rather than their own. `true` posts as the editorial "Weddly editors"
   *  (couple_id null, draft/publish theirs to control via `published`);
   *  omitted or `false` posts under their own account on the same terms as
   *  anyone else's: live immediately, verified only with engagement proof,
   *  flagged when it is 1-2 stars. Deliberately opt-IN: an omitted field used
   *  to mean editorial, which made every admin review an invisible draft.
   *  Ignored for everyone else, who never had the choice to begin with. */
  as_editorial?: boolean;
}

export interface ReviewListResponse {
  items: SupplierReview[];
  nextCursor: string | null;
  summary: ReviewSummary;
  /** Viewer may open the composer: an admin, or any logged-in user with a
   *  verified email who hasn't already reviewed this supplier. */
  can_review: boolean;
  /** Viewer (their couple, or themselves) already has a non-deleted review here. */
  already_reviewed: boolean;
}

/** Admin moderation view of a flagged review (a low-rating open review, still
 *  publicly visible). Carries the fields the moderation queue renders. */
export interface AdminFlaggedReview {
  id: number;
  supplier_id: string;
  /** Best-effort listing name; null for curated code-only suppliers (show id). */
  supplier_name: string | null;
  rating: 1 | 2 | 3 | 4 | 5;
  body: string | null;
  /** Mixed controlled + free-text tags — see SupplierReview.tags. */
  tags: string[];
  author_display_name: string;
  author_kind: "admin" | "couple" | "user" | "visitor";
  created_at: number;
}

export interface AdminFlaggedReviewsResponse {
  items: AdminFlaggedReview[];
  nextCursor: string | null;
}

/** Card- and detail-page-friendly rollup. Stays null until the supplier has
 *  ≥3 published reviews (cold-start gate) so a single 1-star doesn't read as
 *  the supplier's whole reputation. */
export interface ReviewSummary {
  avg_rating: number | null;
  reviews_count: number;
  /** 1★…5★ histogram. Always 5 entries, indexed 0=1★ through 4=5★. */
  histogram: [number, number, number, number, number];
  /** Top tags by mention count, capped to 5. Each item: {tag, count}. Empty
   *  when no reviews carry tags. */
  top_tags: Array<{ tag: SupplierReviewTag; count: number }>;
}

export interface SupplierComment {
  id: number;
  supplier_id: string;
  parent_id: number | null;
  visibility: CommentVisibility;
  body: string;
  author: {
    display_name: string;
    /** True for admin authors — frontend renders the "Weddly" badge. */
    is_admin: boolean;
  };
  created_at: number;
  updated_at: number;
}

export interface CreateCommentBody {
  body: string;
  parent_id?: number | null;
  visibility?: CommentVisibility;
}

export interface CommentListResponse {
  items: SupplierComment[];
  nextCursor: string | null;
}

export interface SupplierBooking {
  id: number;
  supplier_id: string;
  couple_id: number;
  vendor_account_id: number | null;
  event_date: string;
  status: BookingStatus;
  notes: string | null;
  amount_huf: number | null;
  created_at: number;
  updated_at: number;
}

export interface CreateBookingBody {
  event_date: string;
  notes?: string | null;
  amount_huf?: number | null;
}

export interface SupplierAvailability {
  /** Sorted ascending list of 'YYYY-MM-DD' dates the vendor has blocked for the
   *  WHOLE day. Shown as fully booked (red) on the public busy calendar. */
  unavailable_dates: string[];
  /** Sorted ascending 'YYYY-MM-DD' dates the vendor blocked only for certain
   *  hours. The day still has open hours, so it counts as available for
   *  next_available / bookability — couples just see a distinct "partly booked"
   *  marker. */
  partial_dates: string[];
  /** Earliest available date from "today" that is NOT fully blocked and has no
   *  pending booking. Null when the supplier is unclaimed (no vendor calendar
   *  to consult). */
  next_available: string | null;
  /** True when the supplier is claimed by a vendor and therefore accepts
   *  booking inquiries. v1 rejects inquiries on unclaimed listings. */
  bookable: boolean;
  /** Whether this vendor publishes their availability at all. False means they
   *  turned the public calendar off in their own settings, so every field above
   *  is deliberately empty: not "free on every date", but "Weddly does not know,
   *  ask them". The UI drops the busy calendar entirely rather than drawing a
   *  month with nothing marked, which would read as a promise we can't make.
   *  Always true for the vendors who never touched the setting. */
  calendar_public: boolean;
  /** The vendor's recurring weekly working pattern as ISO weekday numbers
   *  (1 = Monday … 7 = Sunday), or null for "works any day".
   *
   *  Sent as the PATTERN rather than as enumerated dates because it describes an
   *  unbounded set — a vendor who only works weekends would otherwise need every
   *  weekday from here to forever listed in `unavailable_dates`. The client
   *  resolves a given day with `resolveDayAvailability` in
   *  shared/vendor_availability.ts, the same function the server uses. */
  available_weekdays: number[] | null;
}

/** Returned by `GET /api/suppliers/:id`. Wraps the standard DirectorySupplier
 *  with the detail-page-only fields. The admin-only `comments_count` is
 *  omitted server-side when the caller isn't admin. */
export interface SupplierDetail extends DirectorySupplier {
  /** Currency of this listing's package prices, resolved from the vendor's
   *  override or the listing country. Always present even when `packages` is
   *  empty so the detail contract never makes a number currency-less. */
  currency: Currency;
  reviews_summary: ReviewSummary;
  /** Number of non-deleted comments on this supplier. Admin-only field —
   *  undefined when the caller is not admin. */
  comments_count?: number;
  /** Earliest available date if the supplier is a claimed vendor account;
   *  null for the unclaimed majority. Public — feeds the shortlist
   *  comparison dialog's "available date" row. */
  next_available?: string | null;
  /** Whether the supplier accepts booking inquiries today (claimed + has a
   *  vendor_account_id). Always present so the CTA logic can branch. */
  bookable: boolean;
  /** Reference-video reel (YouTube today), in vendor drag order. Only claimed
   *  vendors add these, so it's `[]` for the unclaimed majority. Rendered as a
   *  lazy, click-to-play grid right after the photo gallery. */
  videos: ListingVideo[];
  /** Price offers / packages (árajánlat), oldest first. Only claimed vendors
   *  publish these, so `[]` for the unclaimed majority. Rendered as a card
   *  grid with the optional PDF download. */
  packages: ListingPackage[];
  /** Venue profile, spaces and seasonal pricing rules (shared/venue.ts).
   *  Null on every non-venue listing, on a venue that has filled none of it
   *  in, and on a redacted import (the rules ARE pricing). Signed-in only:
   *  the anonymous profile is an allowlist that does not name it. */
  venue: VenueDetail | null;
}

/** One page of the PUBLIC directory (`GET /api/public/vendors`).
 *
 *  The visitor-facing browser shows the same catalogue a signed-in couple sees,
 *  because a directory that hides half of itself is not a directory: a vendor's
 *  own share link would outrank the page that is supposed to list them. What a
 *  visitor does NOT get is any contact value — the cards carry
 *  `has_contact_email` / `has_contact_phone` like every other list, and the
 *  characters themselves need an account (see `SupplierContact`).
 *
 *  Paginated rather than dumped: `offset` + `limit`, with `total` so the page
 *  can say "1024 vendors" and a crawler can walk the pages. */
export interface PublicDirectoryPage {
  vendors: DirectorySupplier[];
  /** Matches for the active filter, not the page size. */
  total: number;
  /** Echo of the applied window, so the client never has to guess what it got. */
  offset: number;
  limit: number;
  /** Facets for the filter UI, each counted against the OTHER active filters so
   *  a chip never offers a combination that returns nothing. */
  categories: { category: SupplierCategory; count: number }[];
  /** `lat`/`lng` are the mean of that town's own placed listings (same idiom
   *  as the showcase's `nearby_origin`), null when none of them have a
   *  coordinate. Feeds the "explore by town" map on the browse page; the
   *  count-only fields elsewhere in the app don't need it. `country` is the
   *  alpha-2 of whichever listing populated the city first — a town name is
   *  one country's in practice, so this is what lets picking a town also set
   *  the country filter, rather than asking the visitor to set both. */
  cities: {
    city: string;
    count: number;
    lat: number | null;
    lng: number | null;
    country: string;
  }[];
  countries: SupplierCountryCount[];
  /** One entry per country, `lat`/`lng` the mean of that country's own placed
   *  listings (same idiom as `cities`), counted against the same category/text
   *  filters as `cities` — unlike `countries` above, which stays unscoped so
   *  the country PICKER never loses an option. Feeds the map's collapsed
   *  view when no country is picked yet: one pin per country instead of one
   *  per town, which is unreadable at continent scale. */
  country_pins: { code: string; count: number; lat: number | null; lng: number | null }[];
  /**
   * Vendors of the SAME category just outside the filtered town, carrying
   * `distance_km`. Only populated when a `category` AND a `city` filter are
   * both active and that combination came back thin (see NEARBY_TRIGGER in
   * `routes/suppliers.ts`): a visitor who searched "venues in Veszprém"
   * never hits a dead end: they get the honest few in town plus everything
   * within an hour's drive. Empty array whenever the trigger doesn't fire, so
   * callers never branch on null. Same idiom as `PublicVendorShowcase.nearby`.
   */
  nearby: (DirectorySupplier & { distance_km: number })[];
  /** The town `nearby` distances are measured from, as the visitor typed it.
   *  Null when there is no nearby block. */
  nearby_origin: string | null;
}

/** `GET /api/suppliers/:id/contact` — one listing's published PHONE, the only
 *  endpoint in the product that hands a contact value over in full.
 *
 *  Session required, and every call spends from a per-user quota shared with the
 *  detail endpoint, so harvesting the directory costs one rate-limited request
 *  per vendor instead of riding along free on the list. Anonymous callers get
 *  401 and never see anything but the masked teaser on the public page. */
export interface SupplierContact {
  /** ALWAYS null. A vendor's mailbox is never handed to a user on any surface
   *  (owner rule, 2026-07-31): couples reach them through the inquiry flow,
   *  which delivers to that address server-side without publishing it. The
   *  field stays so an existing reader compiles and simply gets nothing. */
  contact_email: string | null;
  contact_phone: string | null;
  contact_phone_alt: string | null;
}

/** What an ANONYMOUS visitor may know about a vendor: who they are, what they
 *  say about themselves, what they have shot, and what couples say about them.
 *  Nothing else.
 *
 *  This is an ALLOWLIST and it is a separate type on purpose, not a masked
 *  `SupplierDetail`. The public page used to be the detail payload with a few
 *  fields blanked, and every field added to the detail afterwards was public
 *  the moment it existed. Here a new field is private until somebody types it
 *  into `toPublicVendorProfile`. Packages and the venue details are public
 *  since 2026-10-16 (owner direction: a visitor browsing venues has to be able
 *  to read what a place offers and what it costs). Videos, languages, price
 *  band, phone, website, address, coordinates and availability stay absent:
 *  the public page shows a locked placeholder for them and a sign-up CTA, and
 *  the real values live behind the account on `/app/suppliers/:id`. */
export interface PublicVendorProfile {
  /** Canonical listing id (`v12`), never the URL's spelling. */
  id: string;
  name: string;
  /** Legal company name of a registered vendor, when it differs from `name`. */
  company_name: string | null;
  category: SupplierCategory;
  city: string;
  country: string;
  blurb_hu: string;
  blurb_en: string;
  /** Photo URLs in display order, hero first. Already empty for an imported
   *  profile nobody has claimed (the teaser rule lives upstream). */
  gallery_urls: string[];
  gallery_positions_y?: Record<string, number>;
  /** A registered vendor stands behind this listing: wears the verified check
   *  and needs no "is this your business?" notice. The account id itself is not
   *  exposed. */
  claimed: boolean;
  listing_complete: boolean;
  reviews_summary: ReviewSummary;
  /** The vendor's packages with their guide prices. Already empty for an
   *  imported profile nobody has claimed (packages are pricing, and the teaser
   *  rule upstream takes pricing out). */
  packages: ListingPackage[];
  /** What package money is denominated in. */
  currency: Currency;
  /** The guest range a per-person package converts across. Nothing else on the
   *  public page reads them. */
  capacity_min: number | null;
  capacity_max: number | null;
  /** Venue profile, spaces and pricing rules. Null on non-venue listings, on a
   *  venue that has filled none of it in, and on an unclaimed import. */
  venue: VenueDetail | null;
}

/** `GET /api/public/vendors/:id`: the whole payload of the anonymous vendor
 *  page. `reviews` are published-only. There is no `comments` (Q&A) and no
 *  `availability`: both are behind the account. */
export interface PublicVendorPageData {
  detail: PublicVendorProfile;
  reviews: SupplierReview[];
}
