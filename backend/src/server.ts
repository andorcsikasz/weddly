// Bun.serve() entry point. Wires every route module and starts the server.
// SPA static files are served from frontend/dist when SERVE_FRONTEND=1.

import { existsSync } from "node:fs";
import { join, sep } from "node:path";
import {
  clearSessionCookie,
  rotateSessionToken,
  sessionCredentials,
  sessionCookie,
  verifySessionToken,
} from "./auth/session";
import { CONFIG, REQUIRE_PROD_HARDENING } from "./config";
import { db } from "./db"; // open DB + apply schema
import "./init_households"; // idempotent backfill: couple slugs + households
import { initObservability, captureException, flushObservability } from "./lib/observability";

initObservability();

import {
  corsHeaders,
  corsPreflight,
  type Ctx,
  err as httpErr,
  HttpError,
  Router,
} from "./lib/http";
import { maybeCompress, negotiateEncoding } from "./lib/compression";
import { log, makeLogger } from "./lib/logger";
import {
  GA4_CSP_HASHES,
  GTM_INLINE_CSP_HASH,
  hasPublicSeoPage,
  localeForHost,
  renderIndexHtml,
} from "./lib/seo_ssr";
import { TOOL_FAQ_PATHS, toolPathFor, type ToolFaqSlug } from "../../shared/tool_faq";
import { backfillFoundingAnchor, entitlementBlock } from "./domain/billing";
import { plannerEntitlementBlock } from "./domain/planner_billing";
import { vendorEntitlementBlock } from "./domain/vendor_billing";
import { ensureGeoDb } from "./lib/geoip";
import { storage, keyFromUploadUrl } from "./lib/storage";
import { assertEmailIntegrityAtBoot } from "./domain/emails/integrity_check";
import { startEmailWorker } from "./domain/emails/worker";
import { startPurgeWorker } from "./domain/purge";
import { startBackupWorker, stopBackupWorker } from "./domain/backup";
import { startGoogleCalendarWorker } from "./domain/google_calendar_worker";
import { startSupplierBookingWorker } from "./domain/supplier_booking_worker";
import { backfillVendorPoints } from "./domain/vendor_points";
import { startVendorPointsWorker } from "./domain/vendor_points_worker";
import { backfillPlannerPoints } from "./domain/planner_points";
import { startPlannerPointsWorker } from "./domain/planner_points_worker";
import { startWishlistImageBackfill } from "./domain/wishlist_image_backfill";
import { registerAccommodationRoutes } from "./routes/accommodations";
import { registerAdminAnalyticsRoutes } from "./routes/admin_analytics";
import { registerAdminEmailListRoutes } from "./routes/admin_email_list";
import { registerAdminEmailPreviewRoutes } from "./routes/admin_email_preview";
import { registerAdminFinancialPlannerRoutes } from "./routes/admin_financial_planner";
import { registerAdminPlannerRoutes } from "./routes/admin_planners";
import { registerAdminPublicStatsRoutes } from "./routes/admin_public_stats";
import { registerAdminSupplierRoutes } from "./routes/admin_suppliers";
import { registerAdminReviewRoutes } from "./routes/admin_reviews";
import { registerAdminUserRoutes } from "./routes/admin_users";
import { registerAdminCampaignScheduleRoutes } from "./routes/admin_campaign_schedules";
import { registerAdminOnboardingCampaignRoutes } from "./routes/admin_onboarding_campaign";
import { registerAdminPersonalInviteCampaignRoutes } from "./routes/admin_personal_invite_campaign";
import { registerAdminVendorCampaignRoutes } from "./routes/admin_vendor_campaign";
import { registerAdminVendorReviewCampaignRoutes } from "./routes/admin_vendor_review_campaign";
import { registerAdminVendorRoutes } from "./routes/admin_vendors";
import { registerVendorWaitlistRoutes } from "./routes/vendor_waitlist";
import { registerPlannerWaitlistRoutes } from "./routes/planner_waitlist";
import { registerPlannerRoutes } from "./routes/planner";
import { registerPlannerEventsRoutes } from "./routes/planner_events";
import { registerPlannerPointsRoutes } from "./routes/planner_points";
import { registerPlannerActivationRoutes } from "./routes/planner_activation";
import { registerPlannerAccountRoutes } from "./routes/planner_account";
import { registerActivityRoutes } from "./routes/activity";
import { registerAuthRoutes } from "./routes/auth";
import { registerAuthAppleRoutes } from "./routes/auth_apple";
import { registerAuthGoogleRoutes } from "./routes/auth_google";
import { registerAuthStepUpRoutes } from "./routes/auth_step_up";
import { registerBillingRoutes } from "./routes/billing";
import { requireAdmin } from "./domain/users";
import { registerReferralRoutes } from "./routes/referrals";
import { registerBlogRoutes, seedBlogPostsIfEmpty } from "./routes/blog";
import { registerBudgetRoutes } from "./routes/budget";
import { registerBudgetDocumentRoutes } from "./routes/budget_documents";
import { registerBudgetPaymentRoutes } from "./routes/budget_payments";
import { registerCommunitySupplierRoutes } from "./routes/community_suppliers";
import { registerVerifiedVisitorRoutes } from "./routes/verified_visitors";
import { registerCompanyLookupRoutes } from "./routes/company_lookup";
import { registerTranslateRoutes } from "./routes/translate";
import { registerGeoRoutes } from "./routes/geo";
import { registerIncomeRoutes } from "./routes/income";
import { registerCouplePauseRoutes } from "./routes/couple_pause";
import { registerCoupleRoutes } from "./routes/couples";
import { registerCouplePickRoutes } from "./routes/couple_picks";
import { registerSavedSupplierRoutes } from "./routes/saved_suppliers";
import { registerCoupleSupplierRoutes } from "./routes/couple_suppliers";
import { registerDemoRoutes, runDemoBootSweep } from "./routes/demo";
import { registerDocumentArchiveRoutes } from "./routes/document_archive";
import { registerEmailChangeRoutes } from "./routes/email_change";
import { registerEmailPrefsRoutes } from "./routes/email_prefs";
import { registerEmailTrackRoutes } from "./routes/email_track";
import { registerCoupleCardsRoutes } from "./routes/couple_cards";
import { registerEmailVerifyRoutes } from "./routes/email_verify";
import { registerExportRoutes } from "./routes/export";
import { registerFeedbackRoutes } from "./routes/feedback";
import { registerContentNoticeRoutes } from "./routes/content_notices";
import { registerGoogleCalendarRoutes } from "./routes/google_calendar";
import { registerVendorGoogleCalendarRoutes } from "./routes/vendor_google_calendar";
import { registerGrowthRoutes } from "./routes/growth";
import { registerGuestMessagesRoutes } from "./routes/guest_messages";
import { registerGuestRoutes } from "./routes/guests";
import { registerVendorClaimRoutes } from "./routes/vendor_claim";
import { registerVendorOnboardingRoutes } from "./routes/vendor_onboarding";
import { registerVendorRegisterRoutes } from "./routes/vendor_register";
import { registerVendorListingRoutes } from "./routes/vendor_listing";
import { registerVendorReviewQrRoutes } from "./routes/vendor_review_qr";
import { registerVendorVenueRoutes } from "./routes/vendor_venue";
import { registerVendorAccountRoutes } from "./routes/vendor_account";
import { registerVendorAvailabilityRoutes } from "./routes/vendor_availability";
import { registerVendorClientsRoutes } from "./routes/vendor_clients";
import { registerAiAssistRoutes } from "./routes/ai_assist";
import { registerUserAgentRoutes } from "./routes/user_agents";
import { registerBookingMessageRoutes } from "./routes/booking_messages";
import { registerBookingQuoteRoutes } from "./routes/booking_quotes";
import { registerVendorOfferRoutes } from "./routes/vendor_offers";
import { registerDateHoldRoutes } from "./routes/date_holds";
import { backfillLegacyBookingNotes } from "./domain/booking_messages";
import { backfillNameReview, nameReviewBlock } from "./domain/name_review";
import { registerVendorPointsRoutes } from "./routes/vendor_points";
import { registerVendorStatsRoutes } from "./routes/vendor_stats";
import { registerVendorRevenueRoutes } from "./routes/vendor_revenue";
import { registerVendorTaskRoutes } from "./routes/vendor_tasks";
import { registerVendorAutomationRoutes } from "./routes/vendor_automations";
import { startVendorAutomationWorker } from "./domain/vendor_automations";
import { registerPlannerBillingRoutes } from "./routes/planner_billing";
import { registerVendorBillingRoutes } from "./routes/vendor_billing";
import { registerHealthRoutes } from "./routes/health";
import { registerHoneymoonRoutes } from "./routes/honeymoon";
import { registerHouseholdRoutes } from "./routes/households";
import { registerMoodboardRoutes } from "./routes/moodboard";
import { registerNewsletterRoutes } from "./routes/newsletter";
import { registerNotificationRoutes } from "./routes/notifications";
import { registerPasswordResetRoutes } from "./routes/password_reset";
import { registerPlacesRoutes } from "./routes/places";
import { registerPlanningRoutes } from "./routes/planning";
import { registerWeddingChecklistRoutes } from "./routes/wedding_checklist";
import { registerPrintRoutes } from "./routes/print";
import { registerPublicStatsRoutes } from "./routes/public_stats";
import { registerPublicWeddingRoutes } from "./routes/public_wedding";
import { registerMarketsRoutes } from "./routes/markets";
import { registerPhotoRoutes } from "./routes/photos";
import { registerCameraEventRoutes } from "./routes/camera_events";
import { registerFilmCodeRoutes } from "./routes/film_codes";
import { registerRsvpRoutes } from "./routes/rsvp";
import { registerShareCardRoutes } from "./routes/share_cards";
import { RSVP_BUCKET } from "./routes/rsvp";
import { rateLimit } from "./lib/rate_limit";
import { registerScheduleRoutes } from "./routes/schedule";
import { registerSeatingRoutes } from "./routes/seating";
import { registerSeoRoutes } from "./routes/seo";
import { registerTransferRoutes } from "./routes/transfers";
import { registerWeddingPartyRoutes } from "./routes/wedding_party";
import { registerSupplierCostRoutes } from "./routes/supplier_costs";
import { registerSupplierReviewRoutes } from "./routes/supplier_reviews";
import { registerSupplierCommentRoutes } from "./routes/supplier_comments";
import { registerSupplierBookingRoutes } from "./routes/supplier_bookings";
import { registerOutreachRoutes } from "./routes/outreach";
import { registerSupplierRoutes } from "./routes/suppliers";
import { registerSupplierTaxonomyRoutes } from "./routes/supplier_taxonomy";
import { registerVendorLocationRoutes } from "./routes/vendor_locations";
import { retireLegacyTaxonomy, seedSupplierTaxonomy } from "./domain/supplier_taxonomy";
import { backfillListings } from "./domain/listings";
import { runListingGalleryBackfill } from "./domain/listing_gallery_backfill";
import { runListingImageBackfill } from "./domain/listing_image_backfill";
import { backfillPartnerPropagation, reconcileWishlistSectionFlag } from "./domain/couples";
import { seedDoNotContact } from "./domain/emails/optouts";
import { ensureDefaultSchedules } from "./domain/campaign_schedules";
import { reconcileOrphanCouples } from "./domain/orphan_reconcile";
import {
  backfillPlannerProfilesFromWaitlist,
  backfillWaitlistPlannerConversions,
} from "./domain/planner_conversion";
import { registerUserCoupleRoutes } from "./routes/user_couple";
import { registerUserProfileRoutes } from "./routes/user_profile";
import { backfillIncomeIntoReceivedGifts } from "./domain/received_gifts";
import { registerReceivedGiftsRoutes } from "./routes/received_gifts";
import { registerWishlistRoutes } from "./routes/wishlist";
import { registerQuizRoutes } from "./routes/quiz";
import { registerQuizPlayRoutes } from "./routes/quiz_play";

seedSupplierTaxonomy();
retireLegacyTaxonomy();
// First-boot seed of the public blog. Idempotent — short-circuits when
// the table already has rows so subsequent reboots don't touch DB state.
seedBlogPostsIfEmpty();
// Boot-time mirror of suppliers_data.ts + community_suppliers into the
// unified `listings` table. Idempotent; content_hash short-circuit means
// unchanged rows are no-ops on every subsequent boot.
{
  const counts = backfillListings();
  log.info("listings.backfill", counts);
}
// Suppress every address that has asked us in writing never to be contacted
// again (domain/emails/optouts.ts). Idempotent INSERT OR IGNORE, so it runs on
// every boot and needs no SQL against the production volume.
seedDoNotContact();
// Seed the standing campaign plan (one schedule per campaign family) so the
// console has something to show and the first sweep can compose the first
// round. Idempotent; an operator's tuned interval / cap is never overwritten.
{
  const created = ensureDefaultSchedules();
  if (created > 0) log.info("campaign_schedules.seeded", { created });
}
// Mirror each couple's invited partner across all of that owner's event-
// workspaces (membership only, billing-neutral, idempotent). Fixes existing
// couples whose partner only ever joined their first event so every workspace
// under one account carries the pair. New joins/creates keep it in sync inline.
{
  const owners = backfillPartnerPropagation();
  log.info("partners.backfill", { owners });
}
// Split the legacy supplier_bookings.notes blob into real message rows so the
// new thread opens with the conversation that already happened rather than
// blank. Skips any booking that already has a message, which is what makes it
// idempotent and safe against an inquiry landing between deploy and boot.
backfillLegacyBookingNotes();
// Fold the budget page's old money-in table into the wishlist's received-gifts
// ledger, which is the single source of truth for "what came in" now. Without
// this, every cash gift a couple logged on the budget page vanishes from the
// page that reports it. Idempotent via the UNIQUE income_id index, so this is
// safe on every boot and empties out after the first pass.
{
  const { carried } = backfillIncomeIntoReceivedGifts();
  if (carried > 0) log.info("received_gifts.income_carryover", { carried });
}
// The gift list is one switch now (couples.wishlist_published), so retire the
// second one: any couple still carrying the "wishlist" slug in their design's
// hidden-sections list has it stripped and their publish flag pinned to the
// state their guests already see (off). Idempotent, no-op after the first pass.
{
  const reconciled = reconcileWishlistSectionFlag();
  if (reconciled > 0) log.info("wishlist.section_flag_reconcile", { reconciled });
}
// Notice which workspaces are named after nobody ("x & y", "NŐ & FÉRFI",
// "Bridee & Groomy") and start their three-day clock. Idempotent: an already
// flagged couple keeps its original timestamp, and one that has since been
// fixed is un-flagged here, so the cohort only ever shrinks on its own.
{
  const { flagged, cleared } = backfillNameReview();
  if (flagged > 0 || cleared > 0) log.info("name_review.backfill", { flagged, cleared });
}
// Put every founding verdict on the workspace that can actually spend it. Runs
// AFTER partners.backfill so an anchor that just gained its partner_b_id is
// eligible on this same pass. Heals badges stranded on a secondary by the
// pre-anchor grant (2026-07-06) or by an anchor shift, and grants to anchors
// that hold both partners but no verdict. Slot-neutral and idempotent.
{
  const { moved, granted } = backfillFoundingAnchor();
  if (moved > 0 || granted > 0) log.info("founding.anchor_backfill", { moved, granted });
}
// Reconcile orphaned workspaces: a couple with no member resolvable to a live
// user (e.g. a hard-deleted owner, or a pre-fix non-atomic create that half-
// committed) is unrecoverable, so purge it. Runs AFTER partners.backfill so a
// couple whose owner still exists has its membership healed first and is not
// mistaken for an orphan.
{
  const reconciled = reconcileOrphanCouples();
  if (reconciled > 0) log.info("couples.orphan_reconcile", { reconciled });
}
// Heal accepted planner applicants who landed on a plain couple account instead
// of a planner (the "Regisztrációra vár" mis-route). Account only, idempotent,
// billing-neutral to couple data. New approvals go through the gated
// provision/convert path in admin_planners.ts.
{
  const converted = backfillWaitlistPlannerConversions();
  log.info("planner.convert_backfill", { converted });
  // Heal already-planner accounts whose public profile stayed blank (seeded
  // before profile-seeding existed) so their directory card shows the info they
  // gave on their application (company, city, styles, website).
  const seeded = backfillPlannerProfilesFromWaitlist();
  log.info("planner.profile_backfill", { seeded });
}

const router = new Router();
registerHealthRoutes(router);
registerActivityRoutes(router);
registerAuthRoutes(router);
registerAuthGoogleRoutes(router);
registerAuthAppleRoutes(router);
registerAuthStepUpRoutes(router);
registerPasswordResetRoutes(router);
registerEmailVerifyRoutes(router);
registerEmailChangeRoutes(router);
registerEmailPrefsRoutes(router);
registerEmailTrackRoutes(router);
registerCoupleRoutes(router);
registerCouplePauseRoutes(router);
registerBillingRoutes(router);
registerReferralRoutes(router);
registerExportRoutes(router);
registerDocumentArchiveRoutes(router);
registerGuestRoutes(router);
registerGuestMessagesRoutes(router);
registerHouseholdRoutes(router);
registerBlogRoutes(router);
registerBudgetRoutes(router);
registerBudgetDocumentRoutes(router);
registerBudgetPaymentRoutes(router);
registerIncomeRoutes(router);
registerHoneymoonRoutes(router);
registerMoodboardRoutes(router);
registerNewsletterRoutes(router);
registerNotificationRoutes(router);
registerPlacesRoutes(router);
registerPlanningRoutes(router);
registerWeddingChecklistRoutes(router);
registerPhotoRoutes(router);
registerCameraEventRoutes(router);
registerFilmCodeRoutes(router);
registerMarketsRoutes(router);
registerRsvpRoutes(router);
registerShareCardRoutes(router);
registerPublicStatsRoutes(router);
registerPublicWeddingRoutes(router);
registerScheduleRoutes(router);
registerWishlistRoutes(router);
registerQuizRoutes(router);
registerQuizPlayRoutes(router);
registerReceivedGiftsRoutes(router);
registerSeatingRoutes(router);
registerAccommodationRoutes(router);
registerTransferRoutes(router);
registerWeddingPartyRoutes(router);
registerPrintRoutes(router);
registerSupplierRoutes(router);
registerVendorLocationRoutes(router);
registerSupplierTaxonomyRoutes(router);
registerSupplierCostRoutes(router);
registerSupplierReviewRoutes(router);
registerSupplierCommentRoutes(router);
registerSupplierBookingRoutes(router);
registerCommunitySupplierRoutes(router);
registerVerifiedVisitorRoutes(router);
registerCoupleSupplierRoutes(router);
registerCouplePickRoutes(router);
registerSavedSupplierRoutes(router);
registerCompanyLookupRoutes(router);
registerTranslateRoutes(router);
registerGeoRoutes(router);
registerOutreachRoutes(router);
registerAdminSupplierRoutes(router);
registerAdminReviewRoutes(router);
registerAdminPublicStatsRoutes(router);
registerAdminUserRoutes(router);
registerAdminVendorRoutes(router);
registerAdminVendorCampaignRoutes(router);
registerAdminVendorReviewCampaignRoutes(router);
registerAdminPersonalInviteCampaignRoutes(router);
registerAdminOnboardingCampaignRoutes(router);
registerAdminCampaignScheduleRoutes(router);
registerAdminPlannerRoutes(router);
registerAdminAnalyticsRoutes(router);
registerAdminEmailListRoutes(router);
registerAdminEmailPreviewRoutes(router);
registerAdminFinancialPlannerRoutes(router);
registerVendorWaitlistRoutes(router);
registerPlannerWaitlistRoutes(router);
registerPlannerRoutes(router);
registerPlannerEventsRoutes(router);
registerPlannerPointsRoutes(router);
registerPlannerActivationRoutes(router);
registerPlannerAccountRoutes(router);
registerUserCoupleRoutes(router);
registerUserProfileRoutes(router);
registerFeedbackRoutes(router);
registerCoupleCardsRoutes(router);
registerGoogleCalendarRoutes(router);
registerVendorGoogleCalendarRoutes(router);
registerGrowthRoutes(router);
registerVendorClaimRoutes(router);
registerVendorOnboardingRoutes(router);
registerVendorRegisterRoutes(router);
registerVendorListingRoutes(router);
registerVendorReviewQrRoutes(router);
registerVendorVenueRoutes(router);
registerVendorAccountRoutes(router);
registerVendorAvailabilityRoutes(router);
registerVendorClientsRoutes(router);
registerAiAssistRoutes(router);
registerUserAgentRoutes(router);
registerBookingMessageRoutes(router);
registerBookingQuoteRoutes(router);
registerVendorOfferRoutes(router);
registerDateHoldRoutes(router);
registerVendorStatsRoutes(router);
registerVendorRevenueRoutes(router);
registerVendorPointsRoutes(router);
registerVendorTaskRoutes(router);
registerVendorAutomationRoutes(router);
registerVendorBillingRoutes(router);
registerPlannerBillingRoutes(router);
registerSeoRoutes(router);
registerContentNoticeRoutes(router);
registerDemoRoutes(router);

const IS_PROD = REQUIRE_PROD_HARDENING;

// CSP: Vite emits hashed assets so `'self'` covers our JS/CSS. Plausible script
// is loaded from plausible.io; Sentry browser SDK posts to *.sentry.io. The
// landing pulls Inter from rsms.me + Cormorant Garamond from fonts.googleapis.com,
// so those origins are whitelisted for fonts and stylesheets.
const CSP = [
  "default-src 'self'",
  // Google Identity Services script (https://accounts.google.com/gsi/client)
  // is loaded from the login/register pages to render the "Continue with
  // Google" button. The GSI client also pulls a second script from
  // gstatic.com, so both origins need to be whitelisted.
  // www.googletagmanager.com serves gtm.js and (when GA4 is wired up inside
  // the GTM container) the gtag/js library it injects. Activated only when
  // GTM_CONTAINER_ID is set; the origins stay whitelisted regardless so the
  // header is identical across deploys.
  // Sign in with Apple JS (https://appleid.cdn-apple.com/appleauth/static/jsapi/
  // appleid/1/<locale>/appleid.auth.js) renders the "Continue with Apple"
  // button + drives the popup, so its CDN origin needs script + style here.
  // GTM_INLINE_CSP_HASH allow-lists the one inline GTM bootstrap snippet (the
  // dataLayer `gtm.js` push) without opening the policy to 'unsafe-inline'.
  // Harmless when GTM is disabled — it just allow-lists a script that never
  // appears in the page.
  // Cookie consent is first-party (frontend/src/lib/consent.ts) — no CMP
  // origins to whitelist here any more. Microsoft Clarity loads its tag from
  // www.clarity.ms.
  `script-src 'self' ${GTM_INLINE_CSP_HASH}${GA4_CSP_HASHES ? " " + GA4_CSP_HASHES : ""} https://plausible.io https://accounts.google.com https://apis.google.com https://www.gstatic.com https://www.googletagmanager.com https://appleid.cdn-apple.com https://www.clarity.ms`,
  "style-src 'self' 'unsafe-inline' https://rsms.me https://fonts.googleapis.com https://accounts.google.com https://appleid.cdn-apple.com",
  // Tile servers for the supplier map (Leaflet on /app/suppliers). The
  // tile.openstreetmap.org subdomain pool serves the raster tiles.
  // *.basemaps.cartocdn.com serves the CARTO Voyager basemap used by the guest
  // page's venue map (components/VenueMap.tsx): a softer, warmer style than
  // raw OSM, keyless, free at this volume.
  // *.pinimg.com hosts the Pinterest pin thumbnails rendered by /app/moodboard —
  // the URLs come from the backend's RSS proxy, so only image origins need
  // whitelisting (no Pinterest script/iframe).
  // GA4 (via GTM) falls back to image-pixel beacons in some browsers and the
  // googletagmanager origin serves a 1x1 too, so both need img-src.
  // commons.wikimedia.org + upload.wikimedia.org host the freely-licensed
  // venue photos embedded in blog posts (img blocks). commons.* serves the
  // Special:FilePath redirect; upload.* is the redirect target the browser
  // actually fetches the bytes from, so both origins must be whitelisted.
  // images.unsplash.com hosts the default cover photos referenced from
  // DEFAULT_PHOTO_BY_SLUG in BlogCoverArt — without this the SVG <image>
  // tag is blocked and every default blog cover falls back to the paper
  // composition.
  // img.youtube.com + i.ytimg.com host the vendor video-reel poster thumbnails
  // (hqdefault.jpg) shown before the click-to-play iframe on supplier detail
  // pages; img.youtube.com 302s to i.ytimg.com, so both origins are needed.
  "img-src 'self' data: blob: https://*.tile.openstreetmap.org https://tile.openstreetmap.org https://*.basemaps.cartocdn.com https://*.pinimg.com https://*.googleusercontent.com https://www.googletagmanager.com https://*.google-analytics.com https://commons.wikimedia.org https://upload.wikimedia.org https://images.unsplash.com https://*.clarity.ms https://c.bing.com https://img.youtube.com https://i.ytimg.com",
  "font-src 'self' data: https://rsms.me https://fonts.gstatic.com",
  // GA4 sends its `collect` hits via fetch/sendBeacon to *.google-analytics.com
  // (incl. region1.google-analytics.com) and *.analytics.google.com; gtm.js may
  // also XHR the container config from googletagmanager.com.
  // appleid.apple.com is the authorization origin the Sign in with Apple JS
  // XHRs against while it runs the popup handshake.
  // Microsoft Clarity beacons session data to *.clarity.ms and syncs the
  // MUID via c.bing.com.
  "connect-src 'self' https://plausible.io https://*.sentry.io https://rsms.me https://accounts.google.com https://www.googletagmanager.com https://*.google-analytics.com https://*.analytics.google.com https://appleid.apple.com https://*.clarity.ms https://c.bing.com",
  // OSM's /export/embed.html is iframed by the honeymoon map modal.
  // `blob:` is for the /app/seating PDF preview modal — the generated chart
  // is handed to <iframe src="blob:..."> so the browser's native PDF viewer
  // renders it inline. Without blob: in frame-src the iframe loads blank.
  // accounts.google.com renders the GSI one-tap / button iframe.
  // appleid.apple.com renders the Sign in with Apple popup/iframe.
  // youtube-nocookie.com (privacy-mode) + youtube.com host the vendor
  // reference-video embeds on supplier detail pages; the nocookie host serves
  // the iframe but redirects some players through www.youtube.com, so both are
  // whitelisted.
  "frame-src https://www.openstreetmap.org https://accounts.google.com https://appleid.apple.com https://www.youtube-nocookie.com https://www.youtube.com blob:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  // No plugins/<object>/<embed>. default-src 'self' already covers the fallback;
  // this is the explicit, standard hardening directive.
  "object-src 'none'",
].join("; ");

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  // identity-credentials-get is the Permissions-Policy feature gate FedCM
  // checks before letting the Google One Tap prompt issue a credential.
  // Without it Chrome 117+ silently rejects gsi.prompt() with a CORS-ish
  // console error and the One Tap dialog never appears.
  "Permissions-Policy":
    "geolocation=(self), microphone=(), camera=(), identity-credentials-get=(self)",
  "Content-Security-Policy": CSP,
  ...(IS_PROD ? { "Strict-Transport-Security": "max-age=31536000; includeSubDomains" } : {}),
};

const FRONTEND_DIST = join(import.meta.dir, "..", "..", "frontend", "dist");
const FRONTEND_INDEX = join(FRONTEND_DIST, "index.html");

function clientIpFrom(req: Request): string | null {
  // Test override: parallel test cases (and the load harness) need a unique IP
  // per simulated user so they don't fight over one 5-token auth bucket.
  // NEVER honoured in production — otherwise any client could rotate this
  // header per request and bypass every per-IP auth rate limit.
  if (!IS_PROD) {
    const testIp = req.headers.get("x-test-client-ip");
    if (testIp) return testIp;
  }
  // Trust only the hop appended by our own edge proxy, never the leftmost
  // X-Forwarded-For entry. XFF is client-appendable: a request arriving with
  // `X-Forwarded-For: <spoofed>` is rewritten by Railway's edge to
  // `<spoofed>, <real-client>`, so the LAST entry is the address the trusted
  // proxy actually saw. Taking `split(",")[0]` would let a client rotate the
  // header per request and mint a fresh rate-limit bucket every time,
  // defeating per-IP brute-force throttling. Prefer X-Real-IP (proxy-set,
  // not appendable) and fall back to the rightmost XFF hop.
  const realIp = req.headers.get("x-real-ip");
  if (realIp) return realIp.trim();
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const hops = xff.split(",");
    return hops[hops.length - 1]?.trim() ?? null;
  }
  return null;
}

// Memoised index.html sources, one per SEO locale. The Vite build emits
// `index.html` (HU body, written by frontend/scripts/prerender.ts) and
// `index.en.html` (EN body). Each variant already has the locale's landing
// copy baked into `<div id="root">` so crawlers and the pre-hydration paint
// see real content; the per-request renderer (renderIndexHtml) then splices
// a host-aware <head> block on top with the right canonical, hreflang, and
// og tags.
const indexHtmlSources: Partial<Record<"hu" | "en", string>> = {};
const FRONTEND_INDEX_EN = join(FRONTEND_DIST, "index.en.html");
async function loadIndexHtmlSource(locale: "hu" | "en"): Promise<string> {
  const cached = indexHtmlSources[locale];
  if (cached !== undefined) return cached;
  const path =
    locale === "en" && existsSync(FRONTEND_INDEX_EN) ? FRONTEND_INDEX_EN : FRONTEND_INDEX;
  const text = await Bun.file(path).text();
  indexHtmlSources[locale] = text;
  return text;
}

/** The invite head names the couple for a valid code, so the SSR lookup draws
 *  on the same per-IP budget as the RSVP lookup it mirrors. Over budget the
 *  page still renders, with the generic head. Only `/rsvp/<code>` spends it. */
function rsvpHeadBudgetLeft(pathname: string, clientIp: string | null): boolean {
  if (!/^\/rsvp\/[^/]+$/.test(pathname)) return true;
  try {
    rateLimit(clientIp, "rsvp:get", RSVP_BUCKET);
    return true;
  } catch {
    return false;
  }
}

function isRsvpRoute(pathname: string): boolean {
  return pathname === "/rsvp" || pathname.startsWith("/rsvp/");
}

/** A page whose URL is itself the credential, and which must therefore never
 *  end up in a search index.
 *
 *  robots.txt already Disallows most of these, but robots.txt is the wrong
 *  instrument on its own: it asks a crawler not to FETCH, which neither removes
 *  a URL somebody already indexed nor binds a crawler that ignores it. Only
 *  `noindex` de-indexes, and a crawler has to be allowed to fetch the page to
 *  read it, which is why these stay crawlable and carry the header instead.
 *
 *  `/w/:slug/:code` is the one that was covered by nothing at all. `/w/:slug`
 *  is a couple's public wedding page and is SUPPOSED to be indexed (it is only
 *  served at all when they set `is_public`), but adding the household code to
 *  the same URL turns it into that household's own view: their names, who is
 *  coming, meal choices and dietary notes. Those codes travel through group
 *  chats and get pasted into public places, and once a crawler has followed one
 *  the guest list is in a search result. So the slug alone stays indexable and
 *  anything BELOW it does not. */
function isPrivateByTokenPath(pathname: string): boolean {
  if (
    pathname.startsWith("/invite/") ||
    pathname.startsWith("/reset-password/") ||
    pathname.startsWith("/verify-email/") ||
    pathname.startsWith("/photo-albums/") ||
    pathname.startsWith("/planner-activation/") ||
    pathname.startsWith("/play/") ||
    isRsvpRoute(pathname)
  ) {
    return true;
  }
  // `/w/<slug>` public, `/w/<slug>/<code>` private. Trailing slash on the bare
  // slug is the same page, so it is not treated as a code.
  const w = /^\/w\/[^/]+\/(.+)$/.exec(pathname);
  return w !== null && (w[1] ?? "").length > 0;
}

function isNoIndexPath(pathname: string): boolean {
  return (
    pathname === "/login" ||
    pathname === "/signup" ||
    pathname === "/register" ||
    pathname === "/forgot-password" ||
    pathname === "/onboarding" ||
    pathname === "/rsvp" ||
    pathname === "/suppliers/signup" ||
    pathname === "/suppliers/join" ||
    pathname === "/feedback" ||
    pathname === "/app" ||
    pathname.startsWith("/app/") ||
    pathname === "/vendor" ||
    pathname.startsWith("/vendor/") ||
    pathname.startsWith("/planner/activate/") ||
    pathname.startsWith("/photos/") ||
    isPrivateByTokenPath(pathname) ||
    /^\/(?:change-email|newsletter\/confirm|newsletter\/unsubscribe|verify-supplier|unsubscribe)\//.test(
      pathname,
    ) ||
    /^\/g\/[^/]+\/[^/]+\/?$/.test(pathname)
  );
}

const KNOWN_FRONTEND_EXACT = new Set([
  "/",
  "/about",
  "/blog",
  "/camera",
  "/forgot-password",
  "/impresszum",
  "/imprint",
  "/login",
  "/onboarding",
  "/planners",
  "/privacy",
  "/register",
  "/rsvp",
  "/signup",
  "/terms",
  "/terms/vendor-subscription",
  "/vendor",
  "/vendor/onboarding",
  "/suppliers",
  "/suppliers/browse",
  "/suppliers/signup",
  "/suppliers/join",
]);

function isKnownFrontendPath(pathname: string): boolean {
  const path = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  if (KNOWN_FRONTEND_EXACT.has(path) || hasPublicSeoPage(path)) return true;
  if (path === "/app" || path.startsWith("/app/")) return true;
  if (path === "/vendor" || path.startsWith("/vendor/")) return true;
  return (
    /^\/(?:change-email|invite|newsletter\/confirm|newsletter\/unsubscribe|photos|reset-password|unsubscribe|verify-email|verify-supplier)\/[^/]+$/.test(
      path,
    ) ||
    /^\/planner\/activate\/[^/]+$/.test(path) ||
    /^\/play\/markets\/[^/]+$/.test(path) ||
    /^\/play\/[^/]+$/.test(path) ||
    /^\/rsvp\/[^/]+$/.test(path) ||
    /^\/g\/[^/]+\/[^/]+$/.test(path) ||
    /^\/w\/[^/]+\/[^/]+$/.test(path)
  );
}

/** Strip capability tokens that travel in the URL path before the path is
 *  written to request logs or attached to Sentry. An un-consumed token in a log
 *  line (forwarded to a third-party log service) is a replayable credential —
 *  this covers email verify/change, photo-album links, planner activation,
 *  couple + vendor invites, listing claim, and opt-out generically. Route shape
 *  is preserved. Password reset is unaffected — its token rides in the JSON
 *  body, which is never logged. See lib/log_redact.ts. */
/** decodeURIComponent that returns null on malformed percent-encoding (e.g.
 *  `%ZZ`) instead of throwing a URIError. This path runs OUTSIDE the request
 *  try/catch, so an uncaught throw here would emit a 500 with none of the
 *  security headers / request id every other response carries. */
function safeDecodeURIComponent(s: string): string | null {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
}

/** Boundary check that resolved `child` stays within `base`, treated as a
 *  directory. The trailing separator stops sibling-directory confusion:
 *  `/data/uploads-secret` must NOT pass a `/data/uploads` prefix test. */
function isInsideDir(child: string, base: string): boolean {
  const withSep = base.endsWith(sep) ? base : base + sep;
  return child === base || child.startsWith(withSep);
}

/** Public object namespaces are deliberately narrow. Storage is private by
 * default: adding a new `storage.write()` category does not make it reachable
 * from `/uploads/` until it is reviewed and added here. */
function publicUploadKey(key: string): boolean {
  if (/^blog\/\d+\.(?:jpe?g|png|webp)$/i.test(key)) return true;
  if (/^destination-photos\/[A-Za-z0-9._-]+$/.test(key)) return true;
  if (/^planners\/\d+\/(?:avatar\.(?:jpe?g|png|webp)|portfolio\/|packages\/)/i.test(key)) {
    return true;
  }
  // A picture the couple added to their own DIY card (the key carries the
  // card's random id, the same capability as the wishlist thumbnails).
  // These couple-owned assets are intentionally public-by-URL for a published
  // wedding page, gift list or random-capability guest album. Private document,
  // message and moodboard namespaces never match.
  // `photos/<albumId>/<uploadId>` optionally carries a `-<32-hex>` suffix: rows
  // written before the privacy fix that added it (a9978209) never got one, and
  // this key is the ONLY thing standing between them and this function, which
  // otherwise treats an unmatched key as private. Requiring the suffix
  // unconditionally turned every pre-fix Wedding Film photo into a dead image
  // — the fix's own commit message promised "existing rows keep resolving".
  if (
    /^couples\/\d+\/(?:cover\.(?:jpe?g|png|webp)|site-photo-[12]\.(?:jpe?g|png|webp)|honeymoon-cover\.(?:jpe?g|png|webp)|wishlist\/[a-f0-9]{16}\.(?:jpe?g|png|webp)|supplier-[A-Za-z0-9_-]{8,64}\.(?:jpe?g|png|webp)|photos\/\d+\/\d+(?:-[a-f0-9]{32})?\.(?:jpe?g|png|webp))$/i.test(
      key,
    )
  ) {
    return true;
  }
  const listing = /^listings\/([^/]+)\/(?:hero\.(?:jpe?g|png|webp)|gallery\/|packages\/)/i.exec(
    key,
  );
  if (!listing) return false;
  const listingId = listing[1];
  if (!listingId) return false;
  const listingRow = db
    .prepare(
      `SELECT vendor_account_id, source, profile_imported, hero_image_url
         FROM listings
        WHERE id = ? AND status = 'active'
        LIMIT 1`,
    )
    .get(listingId) as
    | {
        vendor_account_id: number | null;
        source: string;
        profile_imported: number;
        hero_image_url: string | null;
      }
    | undefined;
  if (!listingRow) return false;

  // A claimed vendor owns its namespace and may publish hero, gallery and
  // package objects through the authenticated listing routes.
  if (listingRow.vendor_account_id !== null) return true;

  // Curated AND community profiles may also use the local image mirror, but
  // only for URLs recorded in the public listing. Imported/unclaimed curated
  // profiles intentionally publish one teaser image (redactUnclaimedImport),
  // so their exact hero is allowed while their gallery remains closed until
  // the vendor claims it. Editor-researched curated profiles, and every
  // community listing (a couple's submission an admin has attached photos to
  // via `/api/admin/suppliers/:id/photos` — `profile_imported` is always 0
  // there, never scraped) may publish their recorded gallery too. An
  // arbitrary file copied under either id stays private.
  if (listingRow.source !== "curated" && listingRow.source !== "community") return false;
  const publicUrl = `/uploads/${key}`;
  const withoutQuery = (url: string | null): string | null => url?.split("?")[0] ?? null;
  if (withoutQuery(listingRow.hero_image_url) === publicUrl) return true;
  if (listingRow.profile_imported === 1) return false;

  const photos = db
    .prepare("SELECT url FROM listing_photos WHERE listing_id = ?")
    .all(listingId) as Array<{ url: string }>;
  return photos.some((photo) => withoutQuery(photo.url) === publicUrl);
}

async function tryServeStatic(req: Request, pathname: string): Promise<Response | null> {
  if (pathname.startsWith("/api/")) return null;

  // User-uploaded files (vendor hero images, couple photos, blog covers, …).
  // Served BEFORE the SPA/SERVE_FRONTEND guard because uploads are addressed
  // by a stable `/uploads/<key>` URL whether they live on the persistent
  // /data volume (disk driver) or in Cloudflare R2 (r2 driver) — see
  // `lib/storage.ts`. Traversal guard: decode BEFORE the `..` check so
  // percent-encoded traversal (`%2e%2e`) can't slip past it, then hand the
  // canonical key to the storage backend. Query strings (the `?v=<timestamp>`
  // cache-bust suffix) are already stripped by keyFromUploadUrl.
  if (pathname.startsWith("/uploads/")) {
    const cleanPath = pathname.split("?")[0] ?? pathname;
    const rel = cleanPath.slice("/uploads/".length);
    const decodedRel = rel ? safeDecodeURIComponent(rel) : null;
    if (!decodedRel || decodedRel.includes("..")) return null;
    const key = keyFromUploadUrl(decodedRel);
    if (!key || !publicUploadKey(key)) return null;
    return storage.serve(key);
  }

  if (!CONFIG.serveFrontend) return null;

  const host = req.headers.get("host");

  // /robots.txt and /sitemap.xml are served by registerSeoRoutes (above the
  // SPA fallback in route order), so we don't try to short-circuit them here.

  // Direct file hit (assets in frontend/dist/assets/, OG images, the favicon, …).
  // Vite emits content-hashed filenames into /assets/, so those URLs are
  // immutable for the lifetime of the build — cache them aggressively. Other
  // top-level statics (favicon, og.png, logo.png) can change without a URL
  // change, so they get a short cache instead.
  const decodedPathname = safeDecodeURIComponent(pathname);
  if (decodedPathname === null) return null;
  const filePath = join(FRONTEND_DIST, decodedPathname);
  if (isInsideDir(filePath, FRONTEND_DIST) && existsSync(filePath)) {
    const f = Bun.file(filePath);
    if (await f.exists()) {
      const isHashedAsset = pathname.startsWith("/assets/");
      // Public files keep human-readable names, so their explicit `?v=` token
      // is the deploy-time cache buster. This gives versioned images/fonts the
      // same immutable lifetime as Vite hashes without making mutable icons or
      // HTML sticky. Only asset extensions qualify.
      const isVersionedStatic =
        new URL(req.url).searchParams.has("v") &&
        /\.(?:avif|webp|jpe?g|png|svg|woff2?)$/i.test(pathname);
      const cacheHeader =
        isHashedAsset || isVersionedStatic
          ? "public, max-age=31536000, immutable"
          : "public, max-age=300";
      // Prefer a precompressed sibling (frontend/scripts/precompress.ts emits
      // `<name>.br` / `<name>.gz` for text assets at build time) so we never
      // brotli a megabyte bundle per request. Serving the sibling means we
      // must set the ORIGINAL file's Content-Type by hand (Bun would infer
      // `application/octet-stream` from the `.br`/`.gz` extension) plus the
      // Content-Encoding so the browser decodes it.
      const enc = negotiateEncoding(req.headers.get("accept-encoding"));
      if (enc) {
        const sibling = `${filePath}.${enc === "br" ? "br" : "gz"}`;
        if (existsSync(sibling)) {
          const sf = Bun.file(sibling);
          if (await sf.exists()) {
            return new Response(sf, {
              headers: {
                "Cache-Control": cacheHeader,
                "Content-Type": f.type || "application/octet-stream",
                "Content-Encoding": enc,
                Vary: "Accept-Encoding",
              },
            });
          }
        }
      }
      return new Response(f, { headers: { "Cache-Control": cacheHeader } });
    }
  }

  // SPA fallback for unknown routes — let React Router resolve client-side.
  // The HTML must NOT be cached by browsers/CDNs: every deploy ships a new
  // index.html (with refreshed asset hashes and any pre-hydration SSR body
  // changes), and stale HTML means users see old chunks 404 and old SSR
  // flashes long after the fix has shipped.
  if (existsSync(FRONTEND_INDEX)) {
    if (!isKnownFrontendPath(pathname)) return null;
    // EN is the default for every production request — the visitor's
    // Accept-Language header is intentionally NOT forwarded to the SSR
    // renderer, so an HU navigator still gets the EN SSR. The client
    // re-renders HU on hydration only when the user has explicitly
    // picked HU via the locale switcher (saved to localStorage). The
    // renderer's HU branch is still exercised by tests + internal
    // callers that pass `acceptLanguage` explicitly.
    const locale = localeForHost(host, null);
    const template = await loadIndexHtmlSource(locale);
    const html = renderIndexHtml(template, {
      host,
      pathname,
      isRsvp: isRsvpRoute(pathname),
      acceptLanguage: null,
      rsvpLookupAllowed: rsvpHeadBudgetLeft(pathname, clientIpFrom(req)),
    });
    return new Response(html, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-cache, no-store, must-revalidate",
      },
    });
  }
  return null;
}

// Domains we redirect to the canonical apex host. June 2026 cutover moved the
// apex from weddly.hu to tryweddly.com: weddly.hu (+ www), weddly.xyz (+ www),
// and www.tryweddly.com all bounce to the bare tryweddly.com apex so every
// public URL (canonical, sitemap, OG, email link) resolves to one host. The
// redirect runs ahead of every other handler so even an /api/* call is bounced
// — third-party integrations have to update their base URL.
const LEGACY_HOSTS = new Set([
  "weddly.hu",
  "www.weddly.hu",
  "weddly.xyz",
  "www.weddly.xyz",
  "www.tryweddly.com",
]);
const CANONICAL_HOST = "tryweddly.com";

// 301 strips POST bodies (most clients downgrade to GET). 308 preserves the
// method + body, which matters for `/api/*` POSTs from third-party
// integrations that may still hit the legacy host while their config drifts.
// For browser-facing GET/HEAD navigations we keep 301 so the browser caches
// the redirect aggressively (308's cache semantics are weaker in practice).
const PRESERVE_METHOD = new Set(["POST", "PUT", "PATCH", "DELETE"]);

// Legacy tool-page paths ("/eszkozok/*" HU, "/tools/*" EN) → their new
// language-prefixed home ("/{lang}/tools/{slug}"). Built from
// `TOOL_FAQ_PATHS` so it can't drift from the canonical slug table in
// shared/tool_faq.ts.
const LEGACY_TOOL_PATH_REDIRECTS = new Map<string, string>(
  (Object.keys(TOOL_FAQ_PATHS) as ToolFaqSlug[]).flatMap((key) => {
    const legacy = TOOL_FAQ_PATHS[key];
    return [
      [legacy.hu, toolPathFor("hu", key)],
      [legacy.en, toolPathFor("en", key)],
    ] as const;
  }),
);

async function handleRequest(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const requestId = req.headers.get("x-request-id") ?? crypto.randomUUID();
  const start = performance.now();

  // Legacy-host redirect — runs before CORS preflight handling so even an
  // OPTIONS probe gets bounced. Preserves the path + query so a guest
  // arriving at https://weddly.xyz/rsvp/ABC1234 ends up at the .hu mirror.
  // Use `url.hostname` rather than the raw `Host` header so a `:port`
  // suffix (e.g. on a non-standard reverse-proxy setup) doesn't sneak
  // past the allowlist. URL.hostname is always lowercased + port-free.
  if (LEGACY_HOSTS.has(url.hostname.toLowerCase())) {
    const target = `https://${CANONICAL_HOST}${url.pathname}${url.search}`;
    const status = PRESERVE_METHOD.has(req.method) ? 308 : 301;
    return new Response(null, {
      status,
      headers: { Location: target, "Cache-Control": "public, max-age=3600" },
    });
  }

  // The old weddly.hu -> tryweddly.com recovery redirect appended `?h=1` to
  // escape browsers that had cached the previous redirect in the other
  // direction. It is only a cache-buster, but waiting for the SPA to remove it
  // means crawlers first receive a query-string URL with a `noindex` header.
  // Consolidate it at the server instead, preserving any real query parameters.
  if (url.searchParams.has("h")) {
    url.searchParams.delete("h");
    const search = url.searchParams.toString();
    return new Response(null, {
      status: PRESERVE_METHOD.has(req.method) ? 308 : 301,
      headers: {
        Location: `${url.pathname}${search ? `?${search}` : ""}`,
        "Cache-Control": "public, max-age=3600",
      },
    });
  }

  // Singular-typo redirect — /planner → /planners (permanent, browser-cached).
  if (url.pathname === "/planner") {
    return new Response(null, {
      status: 301,
      headers: { Location: `/planners${url.search}`, "Cache-Control": "public, max-age=3600" },
    });
  }

  // Public terminology is "suppliers" everywhere. Preserve every historic
  // /vendors link (including profile slugs, query strings and signup) with a
  // permanent redirect; internal /vendor and /api/vendors routes are separate
  // product/backend namespaces and intentionally remain unchanged.
  if (url.pathname === "/vendors" || url.pathname.startsWith("/vendors/")) {
    const supplierPath = url.pathname.replace(/^\/vendors(?=\/|$)/, "/suppliers");
    return new Response(null, {
      status: 301,
      headers: {
        Location: `${supplierPath}${url.search}`,
        "Cache-Control": "public, max-age=3600",
      },
    });
  }

  // Legacy tool-page paths → their new /{lang}/tools/{slug} home. Permanent,
  // query string preserved (a `?` on a tool page is share-tracking, not
  // page-identifying, so it always carries over unchanged).
  {
    const target = LEGACY_TOOL_PATH_REDIRECTS.get(url.pathname);
    if (target) {
      return new Response(null, {
        status: PRESERVE_METHOD.has(req.method) ? 308 : 301,
        headers: { Location: `${target}${url.search}`, "Cache-Control": "public, max-age=3600" },
      });
    }
  }

  if (req.method === "OPTIONS") return corsPreflight(req);

  const cors = corsHeaders(req.headers.get("origin"));

  const matched = router.match(req.method, url.pathname);
  if (!matched) {
    const fallback = await tryServeStatic(req, url.pathname);
    if (fallback) {
      const headers = new Headers(fallback.headers);
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
      for (const [k, v] of Object.entries(cors)) headers.set(k, v);
      headers.set("x-request-id", requestId);
      return new Response(fallback.body, { status: fallback.status, headers });
    }
    const r = httpErr(404, "Not found");
    const headers = new Headers(r.headers);
    for (const [k, v] of Object.entries(cors)) headers.set(k, v);
    headers.set("x-request-id", requestId);
    return new Response(r.body, { status: r.status, headers });
  }

  // Auth middleware accepts the legacy/API Bearer header and the browser's
  // HttpOnly session cookie. Browser code never needs to persist the bearer.
  let userId: number | null = null;
  const credentials = sessionCredentials(req);
  if (credentials.mixed) {
    const r = httpErr(400, "Send either a session cookie or a bearer token, not both", {
      code: "mixed_auth_credentials",
    });
    const headers = new Headers(r.headers);
    for (const [k, v] of Object.entries(cors)) headers.set(k, v);
    headers.set("x-request-id", requestId);
    return new Response(r.body, { status: r.status, headers });
  }
  const token = credentials.token;
  if (token) userId = verifySessionToken(token);

  // Cookie-authenticated writes are same-origin only. SameSite=Lax already
  // blocks ordinary cross-site POSTs; this Origin check also covers same-site
  // sibling subdomains and keeps the cookie migration from introducing CSRF.
  const hasBearer = credentials.source === "bearer";
  const hasSessionCookie = credentials.source === "cookie";
  if (
    REQUIRE_PROD_HARDENING &&
    hasSessionCookie &&
    !hasBearer &&
    !["GET", "HEAD", "OPTIONS"].includes(req.method)
  ) {
    const origin = req.headers.get("origin");
    const allowedOrigins = new Set(
      [CONFIG.frontendBaseUrl, process.env.EN_CANONICAL_HOST ?? ""].filter(Boolean).map((value) => {
        try {
          return new URL(value.includes("://") ? value : `https://${value}`).origin;
        } catch {
          return "";
        }
      }),
    );
    if (!origin || !allowedOrigins.has(origin)) {
      const r = httpErr(403, "Cross-site authenticated request rejected");
      const headers = new Headers(r.headers);
      for (const [k, v] of Object.entries(cors)) headers.set(k, v);
      headers.set("x-request-id", requestId);
      return new Response(r.body, { status: r.status, headers });
    }
  }

  if (matched.route.requireAuth && userId === null) {
    const r = httpErr(401, "Not authenticated");
    const headers = new Headers(r.headers);
    for (const [k, v] of Object.entries(cors)) headers.set(k, v);
    headers.set("x-request-id", requestId);
    return new Response(r.body, { status: r.status, headers });
  }

  // Resolve the registered route template before any tenant/billing policy.
  // Besides keeping capability values out of logs, this lets the privileged
  // prefix backstop run at the first authenticated choke point instead of
  // allowing an entitlement/name gate to answer an admin request first.
  const safeRoute = matched.route.path;
  const reqLog = makeLogger({
    requestId,
    method: req.method,
    route: safeRoute,
    ...(userId != null ? { userId } : {}),
  });
  const ctx: Ctx = {
    req,
    url,
    params: matched.params,
    userId,
    clientIp: clientIpFrom(req),
    requestId,
    log: reqLog,
  };
  if (safeRoute.startsWith("/api/admin/")) {
    try {
      requireAdmin(ctx);
    } catch (e) {
      const isHttpErr = e instanceof HttpError;
      const r = isHttpErr
        ? httpErr(e.status, e.message, e.extra)
        : httpErr(500, "Internal server error");
      const headers = new Headers(r.headers);
      for (const [k, v] of Object.entries(cors)) headers.set(k, v);
      headers.set("x-request-id", requestId);
      return new Response(r.body, { status: r.status, headers });
    }
  }

  // Billing read-only gate: a couple whose trial/founding window has lapsed
  // (and who isn't subscribed) may view + export but not edit the workspace.
  // Mutating requests to the edit surfaces get 402 with the billing reason so
  // the frontend can show the "subscription needed" prompt.
  const blockReason =
    entitlementBlock(req.method, url.pathname, userId) ??
    vendorEntitlementBlock(req.method, url.pathname, userId) ??
    plannerEntitlementBlock(req.method, url.pathname, userId);
  if (blockReason) {
    const r = httpErr(402, "Subscription required", {
      code: "subscription_required",
      reason: blockReason,
    });
    const headers = new Headers(r.headers);
    for (const [k, v] of Object.entries(cors)) headers.set(k, v);
    headers.set("x-request-id", requestId);
    return new Response(r.body, { status: r.status, headers });
  }

  // Real-name gate: a workspace whose partner names are placeholders was given
  // three days' notice and did nothing, so the same edit surfaces go read-only.
  // 409 rather than 402: this is not about money, and the frontend routes the
  // two to completely different screens. PATCH /api/couples/current stays open,
  // which is the whole point: the fix is one field away.
  const nameBlock = nameReviewBlock(req.method, url.pathname, userId);
  if (nameBlock) {
    const r = httpErr(409, "Confirm the names on your workspace", {
      code: "name_review_required",
      fields: nameBlock.fields,
      deadline: nameBlock.deadline,
    });
    const headers = new Headers(r.headers);
    for (const [k, v] of Object.entries(cors)) headers.set(k, v);
    headers.set("x-request-id", requestId);
    return new Response(r.body, { status: r.status, headers });
  }

  try {
    const res = await matched.route.handler(ctx);
    const headers = new Headers(res.headers);
    const sessionRoutes = new Set([
      "/api/auth/login",
      "/api/auth/google",
      "/api/auth/apple",
      "/api/auth/change-password",
      "/api/auth/verify/:token",
      "/api/planner/activation/complete",
      "/api/vendor/claim/complete",
      "/api/vendor/register",
      "/api/vendor/register/google",
      "/api/vendor/onboard/complete",
      "/api/demo/start",
      "/api/demo/planner/start",
      "/api/demo/vendor/start",
    ]);
    if (safeRoute === "/api/auth/logout") {
      headers.append("Set-Cookie", clearSessionCookie());
    } else if (sessionRoutes.has(safeRoute) && res.ok) {
      try {
        const payload = (await res.clone().json()) as {
          token?: unknown;
          session?: { token?: unknown };
        };
        const issued =
          typeof payload.token === "string"
            ? payload.token
            : typeof payload.session?.token === "string"
              ? payload.session.token
              : null;
        if (issued) headers.append("Set-Cookie", sessionCookie(issued));
      } catch {
        // A session route returning a non-JSON error is handled normally and
        // never receives a cookie.
      }
    } else if (
      hasBearer &&
      token &&
      userId !== null &&
      req.headers.get("x-weddly-session-migration") === "cookie-v1"
    ) {
      // Explicit one-request legacy-browser migration. Rotate—not copy—the
      // bearer so the script-readable credential stops working as soon as its
      // HttpOnly replacement is delivered. API clients that do not opt in keep
      // ordinary stable bearer semantics.
      const replacement = rotateSessionToken(token);
      if (replacement) {
        headers.append("Set-Cookie", sessionCookie(replacement));
        headers.set("x-weddly-session-migrated", "1");
      }
    }
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
    for (const [k, v] of Object.entries(cors)) headers.set(k, v);
    headers.set("x-request-id", requestId);
    reqLog.info("http.request", {
      status: res.status,
      latency_ms: Math.round(performance.now() - start),
    });
    return new Response(res.body, { status: res.status, headers });
  } catch (e) {
    const isHttpErr = e instanceof HttpError;
    const r = isHttpErr
      ? httpErr(e.status, e.message, e.extra)
      : httpErr(500, "Internal server error");
    const headers = new Headers(r.headers);
    for (const [k, v] of Object.entries(cors)) headers.set(k, v);
    headers.set("x-request-id", requestId);
    const latency_ms = Math.round(performance.now() - start);
    if (isHttpErr) {
      reqLog.warn("http.handled_error", { status: e.status, message: e.message, latency_ms });
    } else {
      reqLog.error("http.unhandled", e, { latency_ms });
      captureException(e, {
        requestId,
        userId,
        route: safeRoute,
        method: req.method,
      });
    }
    return new Response(r.body, { status: r.status, headers });
  }
}

const server = Bun.serve({
  port: CONFIG.port,
  // Hard ceiling on the request body the runtime will buffer. Per-handler
  // length caps (4 MB cover images, 1 MB CSV import, small JSON bodies) only
  // fire AFTER formData()/json()/text() has materialized the whole body, so
  // without this a client could push ~128 MB (Bun's default) per request and
  // exhaust memory on the single instance. 8 MB clears the largest legitimate
  // upload (a 4 MB image plus multipart overhead) with headroom.
  maxRequestBodySize: 8 * 1024 * 1024,
  async fetch(req) {
    inflightRequests++;
    try {
      return await serveOne(req);
    } finally {
      inflightRequests--;
    }
  },
});

// Counts requests currently inside serveOne. The SIGTERM drain below waits on
// this so a redeploy never cuts a response off mid-write.
let inflightRequests = 0;

async function serveOne(req: Request): Promise<Response> {
  let res: Response;
  try {
    res = await handleRequest(req);
  } catch (e) {
    // Last-resort guard: a throw from OUTSIDE handleRequest's own try/catch
    // (e.g. the static/SSR fallback path, which runs before the handler try)
    // would otherwise surface as Bun's default 500 with none of our security
    // headers or request id. Emit a sanitized 500 instead.
    captureException(e, { route: new URL(req.url).pathname, method: req.method });
    res = httpErr(500, "Internal server error");
  }
  // Compress dynamic text responses (SSR HTML, JSON, sitemap/robots/llms).
  // Static assets are served from precompressed siblings inside
  // handleRequest and already carry Content-Encoding, so this is a no-op
  // for them. See lib/compression.ts.
  res = await maybeCompress(req, res);
  // Belt-and-suspenders: guarantee the baseline security headers on EVERY
  // response. The success + static branches in handleRequest already set them;
  // the error branches (401/402/404/500) only set CORS, and the redirect/
  // fallback paths set nothing — this closes that gap in one place.
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(k)) headers.set(k, v);
  }
  // Keep-out-of-the-index rides here rather than on the SPA branch, for the
  // same reason the baseline headers do: it must not depend on which branch
  // answered. Redirects are the exception — their target response owns the
  // indexing decision, and attaching `noindex` to the hop can leave Search
  // Console reporting a robots exclusion instead of consolidating the URL.
  const responseUrl = new URL(req.url);
  const isRedirect = res.status >= 300 && res.status < 400;
  if (!isRedirect && (isNoIndexPath(responseUrl.pathname) || responseUrl.search.length > 0)) {
    headers.set("X-Robots-Tag", "noindex, follow, noarchive");
  }
  return new Response(res.body, { status: res.status, headers });
}

// Graceful shutdown. Railway sends SIGTERM on every redeploy/restart and keeps
// the old container alive alongside the new one for 20s (overlapSeconds in
// railway.json). Without a handler Bun dies instantly and any in-flight
// request surfaces as a 502 at the edge. Here we stop accepting new
// connections, let in-flight requests drain (10s cap, well inside the 20s
// overlap), then close SQLite cleanly so the WAL is checkpointed.
if (process.env.NODE_ENV !== "test") {
  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info("server.shutdown.begin", { signal, inflight: inflightRequests });
    server.stop(); // refuse new connections; in-flight requests keep running
    const deadline = Date.now() + 10_000;
    while (inflightRequests > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (inflightRequests > 0) {
      log.warn("server.shutdown.drain_timeout", { inflight: inflightRequests });
    }
    stopBackupWorker();
    db.close();
    await flushObservability();
    log.info("server.shutdown.done", { signal });
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

// Pause-to-delete sweep — only in real environments. Tests drive it directly.
if (process.env.NODE_ENV !== "test") {
  startBackupWorker();
  startPurgeWorker();
  startEmailWorker();
  // Reconcile couples' Google Calendars whose events changed. No-op unless the
  // Google Calendar integration is configured (GOOGLE_CALENDAR_ENABLED).
  startGoogleCalendarWorker();
  startSupplierBookingWorker();
  // Drain vendor domain events into the Weddly Points ledger, then replay what
  // existing reviews / bookings / profiles would have earned. The backfill is
  // idempotent (dedupe_key), so booting twice awards nothing twice.
  startVendorPointsWorker();
  backfillVendorPoints();
  // Vendor automations: acknowledge new inquiries, remind about unanswered ones,
  // queue post-wedding review requests for the vendor to approve. Every send is
  // behind a dedupe reservation, so a boot in the middle of a sweep re-sends
  // nothing, and an account with nothing armed costs one indexed query.
  startVendorAutomationWorker();
  // Same pair for the planner ledger: drain the planner outbox, then replay what
  // existing profiles / reviews / client links / accepted invitations would have
  // earned. Idempotent through dedupe_key, so booting twice awards nothing twice.
  startPlannerPointsWorker();
  backfillPlannerPoints();
  // Tidy any abandoned demo couples left over from a previous boot — keeps
  // the table sparse even when /api/demo/start hasn't been hit in days.
  runDemoBootSweep();
  // One-time sweep: resolve og:image thumbnails for wishlist rows that have a
  // link but no image (created before link-preview shipped). Non-blocking and
  // self-limiting — each row is attempted exactly once. See the module header.
  startWishlistImageBackfill();
  // Give unclaimed directory vendors a real card photo when their own website
  // publishes one. Seeded, hand-picked galleries go first so their strongest
  // image wins the hero slot; the generic website/og:image pass then fills the
  // remaining rows. Both sweeps are non-blocking, one-shot, SSRF-guarded and
  // re-host the bytes locally, so a slow/dead third-party site neither delays
  // readiness nor leaves the browser hotlinking an external image.
  void runListingGalleryBackfill()
    .catch((err) => {
      log.warn("listing.gallery_backfill.failed", { error: String(err) });
    })
    .then(() =>
      runListingImageBackfill().catch((err) => {
        log.warn("listing.hero_backfill.failed", { error: String(err) });
      }),
    );
  // Boot-time guard against re-introducing the legacy `sendEmail` direct-call
  // pattern. The May 2026 "phishy email" bug lived for months because nothing
  // flagged it; this scan emits a `mailer.integrity.violation` warning at boot
  // when anything outside the central dispatcher imports sendEmail.
  assertEmailIntegrityAtBoot(join(import.meta.dir, "..", ".."));
  // Load (or download, if a MaxMind key is set) the GeoLite2 country DB used to
  // tag signups with a country. Fire-and-forget: a download can take a moment
  // and must never block the listener; signups before it finishes just get a
  // null country. Absent file + no key = country lookup stays disabled.
  void ensureGeoDb();
}

log.info("server.listening", {
  port: server.port,
  serveFrontend: CONFIG.serveFrontend,
  email: !!CONFIG.resendApiKey,
  adminEmailsCount: CONFIG.adminEmails.length,
});
if (CONFIG.adminEmails.length === 0) {
  log.warn("config.no_admin_emails", {
    note: "ADMIN_EMAILS env var is empty — /app/admin/* will be unreachable.",
  });
}
if (!CONFIG.resendApiKey) {
  log.warn("config.no_resend_key", {
    note: "RESEND_API_KEY is unset — every email is logged to stdout instead of delivered. Verify-email, password reset, RSVP notifications, and lifecycle reminders all silently no-op.",
  });
}
// The default-EMAIL_FROM warning is gone — `config.ts` now hard-fails on
// boot if production is left with the resend.dev fallback. In dev the
// fallback is fine, and the boot-time log already reports `email:` health.
