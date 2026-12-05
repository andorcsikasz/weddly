import { Suspense, type JSX, type ReactNode, useEffect, useRef } from "react";
import { Navigate, Route, Routes, useLocation, useParams } from "react-router-dom";
import type { ComponentType } from "react";
import { CookieConsentBanner } from "./components/CookieConsentBanner";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { lazyWithReload } from "./lib/lazy_reload";
import { VerifyEmailGate } from "./components/VerifyEmailGate";
import { useAuth } from "./lib/auth";
import { useT } from "./lib/i18n";
import { clearDemoSessionFlag, isCurrentSessionDemo } from "./lib/demoSession";
import { MARKETING_PAGES } from "@shared/marketing_pages";
import { isUiLocale } from "@shared/locales";
import { TOOL_SLUG_BY_KEY, toolPathFor, type ToolFaqSlug } from "@shared/tool_faq";

// Only the landing route is FCP-critical on `/`. Other public pages have their
// own route chunks: eagerly importing the entire tools, blog and auth surface
// made a first-time landing visitor download code that Lighthouse measured as
// unused. `Page` below already provides the Suspense/loading boundary.
import LandingPage from "./pages/LandingPage";

const AboutPage = lazyWithReload(() => import("./pages/AboutPage"));
const BlogIndexPage = lazyWithReload(() => import("./pages/BlogIndexPage"));
const BlogPostPage = lazyWithReload(() => import("./pages/BlogPostPage"));
const BudgetCalculatorPage = lazyWithReload(() => import("./pages/BudgetCalculatorPage"));
const CountdownPage = lazyWithReload(() => import("./pages/CountdownPage"));
const CoupleCardsPage = lazyWithReload(() => import("./pages/CoupleCardsPage"));
const WeddingChecklistToolPage = lazyWithReload(() => import("./pages/WeddingChecklistToolPage"));
const ForgotPasswordPage = lazyWithReload(() => import("./pages/ForgotPasswordPage"));
const GuestListTemplatePage = lazyWithReload(() => import("./pages/GuestListTemplatePage"));
const RsvpGeneratorPage = lazyWithReload(() => import("./pages/RsvpGeneratorPage"));
const SeatingChartPage = lazyWithReload(() => import("./pages/SeatingChartPage"));
const LoginPage = lazyWithReload(() => import("./pages/LoginPage"));
const NotFoundPage = lazyWithReload(() => import("./pages/NotFoundPage"));
const RegisterPage = lazyWithReload(() => import("./pages/RegisterPage"));
const VendorsPage = lazyWithReload(() => import("./pages/VendorsPage"));
const PlannersPage = lazyWithReload(() => import("./pages/PlannersPage"));
const CameraPage = lazyWithReload(() => import("./pages/CameraPage"));
const CameraStartPage = lazyWithReload(() => import("./pages/CameraStartPage"));
const MarketingContentPage = lazyWithReload(() => import("./pages/MarketingContentPage"));
const GamesPage = lazyWithReload(() => import("./pages/GamesPage"));
const GamesHubPage = lazyWithReload(() => import("./pages/games/GamesHubPage"));
const MarketsPage = lazyWithReload(() => import("./pages/MarketsPage"));
/** The runner is code-split like every other game. Three.js and R3F are the
 *  largest thing a couple who never plays it will download, so they must not be
 *  in the main chunk — see the `three` vendor chunk in vite.config.ts. */
const RunnerGamePage = lazyWithReload(() => import("./pages/games/runner/RunnerGamePage"));
const PlayMarketsPage = lazyWithReload(() => import("./pages/PlayMarketsPage"));
const MarketsScreenPage = lazyWithReload(() => import("./pages/MarketsScreenPage"));
const QuizListPage = lazyWithReload(() => import("./pages/quiz/QuizListPage"));
const QuizBuilderPage = lazyWithReload(() => import("./pages/quiz/QuizBuilderPage"));
const QuizHostPage = lazyWithReload(() => import("./pages/quiz/QuizHostPage"));
const QuizPlayPage = lazyWithReload(() => import("./pages/quiz/QuizPlayPage"));

// The four legal pages are the one exception to "public routes ship eagerly",
// and they earn it by weight rather than by traffic. Each renders the HU and
// EN text side by side, so each one statically imports `locales/hu`: the
// whole Hungarian translation tree, ~126 KB on the wire. Imported eagerly
// they pull that chunk into the entry graph, which means every visitor who
// lands on `/` in English downloads a second full locale for a Terms page
// they are not reading. Lazy here costs a footer-link click one network
// round trip and takes the chunk off the landing page's critical path.
// `Page` already provides the Suspense boundary these need.
const PrivacyPage = lazyWithReload(() => import("./pages/PrivacyPage"));
const TermsPage = lazyWithReload(() => import("./pages/TermsPage"));
const SubscriptionTermsPage = lazyWithReload(() => import("./pages/SubscriptionTermsPage"));
const CoupleSubscriptionTermsPage = lazyWithReload(
  () => import("./pages/CoupleSubscriptionTermsPage"),
);
const PlannerSubscriptionTermsPage = lazyWithReload(
  () => import("./pages/PlannerSubscriptionTermsPage"),
);
const ImprintPage = lazyWithReload(() => import("./pages/ImprintPage"));
const ContentNoticePage = lazyWithReload(() => import("./pages/ContentNoticePage"));

const AppShellLayout = lazyWithReload(() =>
  import("./components/AppShell").then((m) => ({ default: m.AppShellLayout })),
);
const AdminAnalyticsPage = lazyWithReload(() => import("./pages/AdminAnalyticsPage"));
const AdminEmailPreviewPage = lazyWithReload(() =>
  import("./pages/AdminEmailPreviewPage").then((m) => ({ default: m.AdminEmailPreviewPage })),
);
const AdminFinancialPlannerPage = lazyWithReload(() => import("./pages/AdminFinancialPlannerPage"));
const AdminBlogPage = lazyWithReload(() => import("./pages/AdminBlogPage"));
const AdminCoupleCardsPage = lazyWithReload(() => import("./pages/AdminCoupleCardsPage"));
const AdminPublicStatsPage = lazyWithReload(() => import("./pages/AdminPublicStatsPage"));
const AdminFeedbackPage = lazyWithReload(() => import("./pages/AdminFeedbackPage"));
const AdminContentNoticesPage = lazyWithReload(() => import("./pages/AdminContentNoticesPage"));
const AdminFlaggedReviewsPage = lazyWithReload(() => import("./pages/AdminFlaggedReviewsPage"));
const AdminFilmCodesPage = lazyWithReload(() => import("./pages/AdminFilmCodesPage"));
const AdminCategoriesPage = lazyWithReload(() => import("./pages/AdminCategoriesPage"));
const AdminSuppliersPage = lazyWithReload(() => import("./pages/AdminSuppliersPage"));
const AdminUsersPage = lazyWithReload(() => import("./pages/AdminUsersPage"));
const AdminVendorsPage = lazyWithReload(() => import("./pages/AdminVendorsPage"));
const AdminPlannersPage = lazyWithReload(() => import("./pages/AdminPlannersPage"));
const AdminVendorWaitlistPage = lazyWithReload(() => import("./pages/AdminVendorWaitlistPage"));
const AdminVendorCampaignPage = lazyWithReload(() => import("./pages/AdminVendorCampaignPage"));
const AdminVendorReviewCampaignPage = lazyWithReload(
  () => import("./pages/AdminVendorReviewCampaignPage"),
);
const AdminCampaignsPage = lazyWithReload(() => import("./pages/AdminCampaignsPage"));
const AdminPlannerWaitlistPage = lazyWithReload(() => import("./pages/AdminPlannerWaitlistPage"));
const AdminEmailListPage = lazyWithReload(() => import("./pages/AdminEmailListPage"));
const BudgetPage = lazyWithReload(() => import("./pages/BudgetPage"));
const ChangeEmailPage = lazyWithReload(() => import("./pages/ChangeEmailPage"));
const AgentsPage = lazyWithReload(() => import("./pages/AgentsPage"));
const DashboardPage = lazyWithReload(() => import("./pages/DashboardPage"));
const DecisionsPage = lazyWithReload(() => import("./pages/DecisionsPage"));
const DesignPage = lazyWithReload(() => import("./pages/DesignPage"));
const GuestPageEditorPage = lazyWithReload(() => import("./pages/GuestPageEditorPage"));
const GuestsPage = lazyWithReload(() => import("./pages/GuestsPage"));
const HoneymoonPage = lazyWithReload(() => import("./pages/HoneymoonPage"));
const RateVendorsPage = lazyWithReload(() => import("./pages/RateVendorsPage"));
const InvitePage = lazyWithReload(() => import("./pages/InvitePage"));
const LogisticsPage = lazyWithReload(() => import("./pages/LogisticsPage"));
const MediaPage = lazyWithReload(() => import("./pages/MediaPage"));
const MoodboardPage = lazyWithReload(() => import("./pages/MoodboardPage"));
const NewsletterConfirmPage = lazyWithReload(() => import("./pages/NewsletterConfirmPage"));
const OnboardingWizard = lazyWithReload(() => import("./pages/OnboardingWizard"));
const PlanningPage = lazyWithReload(() => import("./pages/PlanningPage"));
const ProfilePage = lazyWithReload(() => import("./pages/ProfilePage"));
const SettingsLayout = lazyWithReload(() => import("./pages/SettingsLayout"));
const BillingSettings = lazyWithReload(() => import("./pages/BillingSettings"));
const ResetPasswordPage = lazyWithReload(() => import("./pages/ResetPasswordPage"));
const GuestPhotoPage = lazyWithReload(() => import("./pages/GuestPhotoPage"));
const RsvpCheckinPage = lazyWithReload(() => import("./pages/RsvpCheckinPage"));
const RsvpPage = lazyWithReload(() => import("./pages/RsvpPage"));
const SchedulePage = lazyWithReload(() => import("./pages/SchedulePage"));
const SeatingPage = lazyWithReload(() => import("./pages/SeatingPage"));
const SuppliersPage = lazyWithReload(() => import("./pages/SuppliersPage"));
const MessagesPage = lazyWithReload(() => import("./pages/MessagesPage"));
const OfferComparePage = lazyWithReload(() => import("./pages/OfferComparePage"));
const SupplierDetailPage = lazyWithReload(() => import("./pages/SupplierDetailPage"));
const PlannerDetailPage = lazyWithReload(() => import("./pages/PlannerDetailPage"));
const PublicVendorPage = lazyWithReload(() => import("./pages/PublicVendorPage"));
const VendorBrowsePage = lazyWithReload(() => import("./pages/VendorBrowsePage"));
const CategoryCityLandingPage = lazyWithReload(() => import("./pages/CategoryCityLandingPage"));
const TimelinePage = lazyWithReload(() => import("./pages/TimelinePage"));
const VerifyEmailPage = lazyWithReload(() => import("./pages/VerifyEmailPage"));
const VendorClaimVerifyPage = lazyWithReload(() => import("./pages/VendorClaimVerifyPage"));
const VendorActivatePage = lazyWithReload(() => import("./pages/VendorActivatePage"));
const PlannerActivatePage = lazyWithReload(() => import("./pages/PlannerActivatePage"));
const VendorRegisterPage = lazyWithReload(() => import("./pages/VendorRegisterPage"));
const VendorQuickJoinPage = lazyWithReload(() => import("./pages/VendorQuickJoinPage"));
const VendorOnboardingPage = lazyWithReload(() => import("./pages/vendor/VendorOnboardingPage"));
// VendorHomePage (pages/VendorHomePage.tsx) is the legacy standalone listing
// editor — its body will be lifted into the in-shell VendorListingPage by a
// feature agent, so it's no longer routed directly here.
const VendorShellLayout = lazyWithReload(() =>
  import("./components/VendorShell").then((m) => ({ default: m.VendorShellLayout })),
);
const VendorDashboardPage = lazyWithReload(() => import("./pages/vendor/VendorDashboardPage"));
const VendorClientsPage = lazyWithReload(() => import("./pages/vendor/VendorClientsPage"));
const VendorClientDetailPage = lazyWithReload(
  () => import("./pages/vendor/VendorClientDetailPage"),
);
const VendorListingPage = lazyWithReload(() => import("./pages/vendor/VendorListingPage"));
const VendorProfilePreviewPage = lazyWithReload(
  () => import("./pages/vendor/VendorProfilePreviewPage"),
);
const VendorCalendarPage = lazyWithReload(() => import("./pages/vendor/VendorCalendarPage"));
const VendorStatsPage = lazyWithReload(() => import("./pages/vendor/VendorStatsPage"));
const VendorReviewsPage = lazyWithReload(() => import("./pages/vendor/VendorReviewsPage"));
const VendorBillingPage = lazyWithReload(() => import("./pages/vendor/VendorBillingPage"));
const VendorSettingsPage = lazyWithReload(() => import("./pages/vendor/VendorSettingsPage"));
const VendorSettingsLayout = lazyWithReload(() => import("./pages/vendor/VendorSettingsLayout"));
const VendorSettingsCompany = lazyWithReload(() => import("./pages/vendor/VendorSettingsCompany"));
const VendorSettingsData = lazyWithReload(() => import("./pages/vendor/VendorSettingsData"));
const VendorSettingsAutomations = lazyWithReload(
  () => import("./pages/vendor/VendorSettingsAutomations"),
);
const VendorSettingsSchedule = lazyWithReload(
  () => import("./pages/vendor/VendorSettingsSchedule"),
);
const VerifySupplierPage = lazyWithReload(() => import("./pages/VerifySupplierPage"));
const WeddingWebsitePage = lazyWithReload(() => import("./pages/WeddingWebsitePage"));
const WishlistEditorPage = lazyWithReload(() => import("./pages/WishlistEditorPage"));
const PlannerShellLayout = lazyWithReload(() =>
  import("./components/PlannerShell").then((m) => ({ default: m.PlannerShellLayout })),
);
const PlannerHomePage = lazyWithReload(() => import("./pages/PlannerHomePage"));
const PlannerClientsPage = lazyWithReload(() => import("./pages/planner/PlannerClientsPage"));
const PlannerCalendarPage = lazyWithReload(() => import("./pages/planner/PlannerCalendarPage"));
const PlannerStatsPage = lazyWithReload(() => import("./pages/planner/PlannerStatsPage"));
const PlannerOnboardingPage = lazyWithReload(() => import("./pages/PlannerOnboardingPage"));
const PlannerMessagesPage = lazyWithReload(() => import("./pages/PlannerMessagesPage"));
const PlannerProfilePage = lazyWithReload(() => import("./pages/PlannerProfilePage"));
const PlannerSettingsLayout = lazyWithReload(() => import("./pages/planner/PlannerSettingsLayout"));
const PlannerSettingsAccount = lazyWithReload(
  () => import("./pages/planner/PlannerSettingsAccount"),
);
const PlannerSettingsOfferings = lazyWithReload(
  () => import("./pages/planner/PlannerSettingsOfferings"),
);
const PlannerSettingsSubscription = lazyWithReload(
  () => import("./pages/planner/PlannerSettingsSubscription"),
);
const PlannerSettingsData = lazyWithReload(() => import("./pages/planner/PlannerSettingsData"));
const PlannerBillingPage = lazyWithReload(() => import("./pages/planner/PlannerBillingPage"));
const PlannerClientPage = lazyWithReload(() => import("./pages/planner/PlannerClientPage"));

// Session-storage flag set by VerifyEmailGate when the user opts into the
// "continue with limited access" path. Lets the gate downgrade to an
// in-AppShell banner so the user can poke around the workspace structure
// while still being blocked at the backend by `requireVerifiedAuth` on
// write endpoints. The flag is session-scoped on purpose — a tab reload
// after verification clears it, and a hard logout/login also clears.
const VERIFY_BYPASS_SESSION_KEY = "weddly.verify.bypass";
function verifyBypassed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.sessionStorage.getItem(VERIFY_BYPASS_SESSION_KEY) === "1";
  } catch {
    return false;
  }
}

function RequireAuth({ children }: { children: JSX.Element }) {
  const { user, loading } = useAuth();
  if (loading) return <FullScreenLoader />;
  if (!user) return <Navigate to="/login" replace />;
  if (!user.verified_email && !verifyBypassed()) {
    return <VerifyEmailGate email={user.email} />;
  }
  return children;
}

function RequireAdmin({ children }: { children: JSX.Element }) {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (user && !user.is_admin) return <Navigate to="/app" replace />;
  // Admin surface rides the landing's General Sans voice (`font-grotesk`)
  // rather than the app's default Inter, per user direction 2026-06-02.
  return <div className="font-grotesk">{children}</div>;
}

// Like RequireAuth but also gates out planner accounts — they get redirected
// to /app/planner so they don't land inside the couple workspace by accident.
function RequireCoupleAuth({ children }: { children: JSX.Element }) {
  const { user, loading } = useAuth();
  if (loading) return <FullScreenLoader />;
  if (!user) return <Navigate to="/login" replace />;
  // Vendors have their own workspace at /vendor — never the couple /app shell.
  if (user.role === "vendor") return <Navigate to="/vendor" replace />;
  // Planners with an active client couple (couple_id set) are allowed through;
  // planners with no active client bounce to their own dashboard.
  if (user.user_type === "planner" && !user.couple_id)
    return <Navigate to="/app/planner" replace />;
  if (!user.verified_email && !verifyBypassed()) {
    return <VerifyEmailGate email={user.email} />;
  }
  return children;
}

// Gate for the vendor workspace (/vendor/*). Vendor role only — anyone else is
// bounced to the couple /app (which itself re-routes planners). Unverified
// vendors hit the same VerifyEmailGate as couples.
function RequireVendorAuth({ children }: { children: JSX.Element }) {
  const { user, loading } = useAuth();
  if (loading) return <FullScreenLoader />;
  if (!user) return <Navigate to="/login" replace />;
  if (user.role !== "vendor") return <Navigate to="/app" replace />;
  if (!user.verified_email && !verifyBypassed()) {
    return <VerifyEmailGate email={user.email} />;
  }
  return children;
}

// Lighter vendor gate for the post-signup onboarding wizard: role only, NO
// verify gate — a fresh self-serve vendor should be able to finish onboarding
// before clicking the verification email (mirrors couples reaching /onboarding
// pre-verification). The wizard's own load redirects to /vendor if already done.
function RequireVendorRole({ children }: { children: JSX.Element }) {
  const { user, loading } = useAuth();
  if (loading) return <FullScreenLoader />;
  if (!user) return <Navigate to="/login" replace />;
  if (user.role !== "vendor") return <Navigate to="/app" replace />;
  return children;
}

/** Legacy `/g/:slug/:code` → `/w/:slug/:code`. The merged Vendégoldal
 *  endpoint now serves both audiences (anonymous + invited + confirmed)
 *  from a single React component, so we forward old guest-portal links
 *  to the unified surface. `replace` so the back button doesn't bounce. */
function GuestPageRedirect() {
  const { slug = "", code = "" } = useParams<{ slug: string; code: string }>();
  return <Navigate to={`/w/${encodeURIComponent(slug)}/${encodeURIComponent(code)}`} replace />;
}

/** Legacy `/app/games/:quizId(/host)` → `/app/games/quiz/:quizId(/host)`,
 *  from before the quiz and markets games were pulled under one `/app/games`
 *  hub (see `GamesHubPage`). `/app/markets` → `/app/games/markets` is a
 *  plain static redirect, next to the other legacy routes below. */
function QuizBuilderLegacyRedirect() {
  const { quizId = "" } = useParams<{ quizId: string }>();
  return <Navigate to={`/app/games/quiz/${encodeURIComponent(quizId)}`} replace />;
}

function QuizHostLegacyRedirect() {
  const { quizId = "" } = useParams<{ quizId: string }>();
  return <Navigate to={`/app/games/quiz/${encodeURIComponent(quizId)}/host`} replace />;
}

/** Legacy `/register` → `/signup`. Planner invite emails and referral share
 *  links minted before 2026-07 pointed at /register, which never existed as a
 *  route. Keep the query string (`?planner_invite=`, `?ref_code=`) so those
 *  links still land on a working signup. */
function RegisterRedirect() {
  const { search } = useLocation();
  return <Navigate to={{ pathname: "/signup", search }} replace />;
}

/** Legacy `/app/dashboard` → `/app` (the dashboard is the index route),
 *  keeping the `#invite-partner` anchor from old reminder emails. */
function DashboardLegacyRedirect() {
  const { hash } = useLocation();
  return <Navigate to={{ pathname: "/app", hash }} replace />;
}

/** Legacy `/app/messages/:bookingId` deep links (every backend mail into a
 *  thread) now live under the vendors page. Preserve the thread id through the
 *  move so an old email click still lands on the right conversation. */
function LegacyMessagesThreadRedirect() {
  const { bookingId } = useParams<{ bookingId: string }>();
  return <Navigate to={`/app/vendors/messages/${bookingId}`} replace />;
}

/** Visible unsubscribe links in lifecycle emails point at
 *  `/unsubscribe/<token>`. In production the backend router serves that path
 *  directly (before the SPA fallback); this route only exists so the dev
 *  server — where Vite owns the origin — forwards to the proxied API. */
function UnsubscribeRedirect() {
  const { token = "" } = useParams<{ token: string }>();
  useEffect(() => {
    window.location.replace(`/api/unsubscribe/${encodeURIComponent(token)}`);
  }, [token]);
  return <FullScreenLoader />;
}

export function RedirectIfAuthed({ children }: { children: JSX.Element }) {
  const { user, loading, logout } = useAuth();
  // A live *demo* session must never block the auth forms. The throwaway
  // Shrek & Fiona session is "authed" from React's point of view, so a
  // visitor who launched the demo and then lands on /signup or /login by any
  // route other than the in-overlay convert button (a header link, a typed
  // URL, the back button) would otherwise be bounced straight back into the
  // demo workspace at /app — i.e. "registration just shows the demo". Treat
  // arriving here with a demo session as intent to convert: tear the demo
  // down and render the form. Real sessions still bounce to /app.
  const demoSession = isCurrentSessionDemo();
  useEffect(() => {
    if (user && demoSession) {
      clearDemoSessionFlag();
      void logout();
    }
  }, [user, demoSession, logout]);
  if (loading) return <FullScreenLoader />;
  if (user && !demoSession) {
    const dest =
      user.role === "vendor" ? "/vendor" : user.user_type === "planner" ? "/app/planner" : "/app";
    return <Navigate to={dest} replace />;
  }
  return children;
}

function FullScreenLoader() {
  return (
    <div
      data-route-loader
      className="flex min-h-[60vh] items-center justify-center"
      role="status"
      aria-label="Loading"
    >
      <span
        aria-hidden="true"
        className="h-7 w-7 animate-spin rounded-full border-2 border-paper-300 border-t-steel-600 dark:border-umber-700 dark:border-t-steel-300"
      />
    </div>
  );
}

// Per-route boundary so a render error in one page doesn't take down the
// whole app — the user can navigate to a sibling route via the fallback's
// "Go to home" link without a full reload. Suspense wraps the children so
// lazy()-d chunks render the loader during their network fetch.
function Page({ children }: { children: ReactNode }) {
  return (
    <ErrorBoundary>
      <Suspense fallback={<FullScreenLoader />}>{children}</Suspense>
    </ErrorBoundary>
  );
}

/** Scroll the viewport to the top on every client-side route change.
 *  Without this, navigating from a long landing page (or the bottom of a
 *  /blog post) into another route preserves the previous scroll position,
 *  which the user reads as "the page is broken". Honours anchor links so
 *  `#section` jumps still land on the intended target. */
function ScrollToTop() {
  const { pathname, hash } = useLocation();
  // Some pages (e.g. the Design page's fine-tune rows) mirror in-page UI state
  // into the hash without navigating anywhere, and manage their own scrolling
  // for it. Only force a scroll when the ROUTE actually changed — a same-page
  // hash toggle must leave the viewport exactly where the couple left it.
  const prevPathnameRef = useRef(pathname);
  useEffect(() => {
    const pathnameChanged = prevPathnameRef.current !== pathname;
    prevPathnameRef.current = pathname;
    if (!hash) {
      if (pathnameChanged) window.scrollTo(0, 0);
      return;
    }
    // The browser only resolves a hash on a full page load, so on a
    // client-side navigation into `/privacy#directory-listings` nothing
    // moves unless we do it. rAF gives the incoming route one frame to
    // mount its headings before we look for the target.
    const raf = requestAnimationFrame(() => {
      const target = document.getElementById(hash.slice(1));
      if (target) target.scrollIntoView();
      else if (pathnameChanged) window.scrollTo(0, 0);
    });
    return () => cancelAnimationFrame(raf);
  }, [pathname, hash]);
  return null;
}

/** Preserve old public links while consolidating every human-facing supplier
 * URL on `/suppliers`. Production performs the same redirect at the server
 * edge; this keeps Vite dev and client-side navigation equally compatible. */
function LegacyVendorsRedirect() {
  const { pathname, search, hash } = useLocation();
  const supplierPath = pathname.replace(/^\/vendors(?=\/|$)/, "/suppliers");
  return <Navigate to={`${supplierPath}${search}${hash}`} replace />;
}

/** `/{lang}/tools/{slug}` — the language-prefixed SEO tool pilot. One
 *  parametrized route stands in for what would otherwise be 7 tools × 5
 *  languages = 35 near-identical `<Route>` blocks; adding a tool needs one
 *  new line in `TOOL_PAGE_BY_KEY` below and nothing else here. The slug
 *  itself comes from `shared/tool_faq.ts` so it can never drift from the
 *  redirect table `server.ts` builds from the same source. */
const TOOL_PAGE_BY_KEY: Record<ToolFaqSlug, ComponentType> = {
  budget_calculator: BudgetCalculatorPage,
  countdown: CountdownPage,
  guest_list_template: GuestListTemplatePage,
  seating_chart: SeatingChartPage,
  rsvp_generator: RsvpGeneratorPage,
  couple_cards: CoupleCardsPage,
  wedding_checklist: WeddingChecklistToolPage,
};

const TOOL_KEY_BY_SLUG = new Map<string, ToolFaqSlug>(
  (Object.keys(TOOL_SLUG_BY_KEY) as ToolFaqSlug[]).map((key) => [TOOL_SLUG_BY_KEY[key], key]),
);

export function ToolLangRoute() {
  const { lang, slug } = useParams();
  const { setLocale } = useT();
  const validLang = isUiLocale(lang) ? lang : null;
  const key = slug ? TOOL_KEY_BY_SLUG.get(slug) : undefined;

  // Landing on a language-prefixed URL is as explicit a language choice as
  // clicking the switcher — sync it into app state so the rest of the page
  // (which reads locale via useT(), not the URL) renders to match.
  useEffect(() => {
    if (validLang) setLocale(validLang);
  }, [validLang, setLocale]);

  if (!validLang || !key) return <NotFoundPage />;
  const ToolPage = TOOL_PAGE_BY_KEY[key];
  return <ToolPage />;
}

export default function App() {
  return (
    <>
      <ScrollToTop />
      <CookieConsentBanner />
      <Routes>
        <Route
          path="/"
          element={
            <Page>
              <LandingPage />
            </Page>
          }
        />
        <Route
          path="/games"
          element={
            <Page>
              <GamesPage />
            </Page>
          }
        />
        {Object.values(MARKETING_PAGES).map((marketingPage) => (
          <Route
            key={marketingPage.path}
            path={marketingPage.path}
            element={
              <Page>
                <MarketingContentPage page={marketingPage} />
              </Page>
            }
          />
        ))}
        <Route
          path="/suppliers"
          element={
            <Page>
              <VendorsPage />
            </Page>
          }
        />
        {/* In-person signup: the QR an admin shows a vendor opens this.
            Full-bleed and self-contained, so it reads like a native sheet. */}
        <Route
          path="/suppliers/join"
          element={
            <RedirectIfAuthed>
              <Page>
                <VendorQuickJoinPage />
              </Page>
            </RedirectIfAuthed>
          }
        />
        <Route
          path="/suppliers/signup"
          element={
            <RedirectIfAuthed>
              <Page>
                <VendorRegisterPage />
              </Page>
            </RedirectIfAuthed>
          }
        />
        {/* Public, unauthenticated "browse teaser" — a photos-only directory
            sample. Static path, declared before the `:supplier_id` param route
            so it wins. */}
        <Route
          path="/suppliers/browse"
          element={
            <Page>
              <VendorBrowsePage />
            </Page>
          }
        />
        {/* Category × city SEO landing pages — /eskuvoi-szolgaltatok/:cat/:city
         *  (HU) and /wedding-vendors/:cat/:city (EN). Both mount the same
         *  component; the slugs are resolved server-side (see
         *  GET /api/public/vendor-locations/:cat/:city). Declared before the
         *  `:supplier_id` param route below for the same reason /suppliers/browse
         *  is: a static-shaped path must win over a param route. */}
        <Route
          path="/eskuvoi-szolgaltatok/:categorySlug/:citySlug"
          element={
            <Page>
              <CategoryCityLandingPage />
            </Page>
          }
        />
        <Route
          path="/wedding-vendors/:categorySlug/:citySlug"
          element={
            <Page>
              <CategoryCityLandingPage />
            </Page>
          }
        />
        {/* Public, unauthenticated supplier profile — the shareable page a couple
            sends to someone outside Wēddly. Static `/suppliers/signup` above wins
            over this param route. */}
        <Route
          path="/suppliers/:supplier_id"
          element={
            <Page>
              <PublicVendorPage />
            </Page>
          }
        />
        <Route path="/vendors/*" element={<LegacyVendorsRedirect />} />
        <Route
          path="/planners"
          element={
            <Page>
              <PlannersPage />
            </Page>
          }
        />
        <Route path="/planner" element={<Navigate to="/planners" replace />} />
        {/* SEO tool pages live at /{lang}/tools/{slug} — one language per UI
         *  locale, one canonical (English-word) slug per tool. See
         *  `ToolLangRoute` above and shared/tool_faq.ts for the slug table. */}
        <Route
          path="/:lang/tools/:slug"
          element={
            <Page>
              <ToolLangRoute />
            </Page>
          }
        />
        {/* Legacy /eszkozok/* (HU) and /tools/* (EN) paths 301 at the server
         *  edge (server.ts); these client-side redirects are defense-in-depth
         *  for same-tab SPA navigation that never reaches the server, e.g. a
         *  stale in-app <Link> or a browser history entry from before the
         *  URL structure changed. */}
        <Route
          path="/eszkozok/eskuvo-koltsegvetes-kalkulator"
          element={<Navigate to={toolPathFor("hu", "budget_calculator")} replace />}
        />
        <Route
          path="/tools/wedding-budget-calculator"
          element={<Navigate to={toolPathFor("en", "budget_calculator")} replace />}
        />
        <Route
          path="/eszkozok/eskuvo-visszaszamlalo"
          element={<Navigate to={toolPathFor("hu", "countdown")} replace />}
        />
        <Route
          path="/tools/wedding-countdown"
          element={<Navigate to={toolPathFor("en", "countdown")} replace />}
        />
        <Route
          path="/eszkozok/vendeglista-sablon"
          element={<Navigate to={toolPathFor("hu", "guest_list_template")} replace />}
        />
        <Route
          path="/tools/guest-list-template"
          element={<Navigate to={toolPathFor("en", "guest_list_template")} replace />}
        />
        <Route
          path="/eszkozok/ultetesi-rend-keszito"
          element={<Navigate to={toolPathFor("hu", "seating_chart")} replace />}
        />
        <Route
          path="/tools/seating-chart-builder"
          element={<Navigate to={toolPathFor("en", "seating_chart")} replace />}
        />
        <Route
          path="/eszkozok/rsvp-szoveg-generator"
          element={<Navigate to={toolPathFor("hu", "rsvp_generator")} replace />}
        />
        <Route
          path="/tools/rsvp-text-generator"
          element={<Navigate to={toolPathFor("en", "rsvp_generator")} replace />}
        />
        <Route
          path="/eszkozok/100-kerdes-eskuvo-elott"
          element={<Navigate to={toolPathFor("hu", "couple_cards")} replace />}
        />
        <Route
          path="/tools/100-questions-before-marriage"
          element={<Navigate to={toolPathFor("en", "couple_cards")} replace />}
        />
        <Route
          path="/eszkozok/eskuvoi-ellenorzolista"
          element={<Navigate to={toolPathFor("hu", "wedding_checklist")} replace />}
        />
        <Route
          path="/tools/wedding-checklist"
          element={<Navigate to={toolPathFor("en", "wedding_checklist")} replace />}
        />
        <Route
          path="/privacy"
          element={
            <Page>
              <PrivacyPage />
            </Page>
          }
        />
        <Route
          path="/terms"
          element={
            <Page>
              <TermsPage />
            </Page>
          }
        />
        <Route
          path="/terms/vendor-subscription"
          element={
            <Page>
              <SubscriptionTermsPage />
            </Page>
          }
        />
        {/* Draft, unreviewed content — reachable only by direct URL and from
         *  the checkout acceptance checkbox, deliberately not in the site's
         *  footer/legal nav. See CoupleSubscriptionTermsPage.tsx. */}
        <Route
          path="/terms/couple-subscription"
          element={
            <Page>
              <CoupleSubscriptionTermsPage />
            </Page>
          }
        />
        <Route
          path="/terms/planner-subscription"
          element={
            <Page>
              <PlannerSubscriptionTermsPage />
            </Page>
          }
        />
        <Route
          path="/report-content"
          element={
            <Page>
              <ContentNoticePage />
            </Page>
          }
        />
        <Route
          path="/about"
          element={
            <Page>
              <AboutPage />
            </Page>
          }
        />
        <Route
          path="/camera"
          element={
            <Page>
              <CameraPage />
            </Page>
          }
        />
        {/* The non-Weddly path: name the wedding, pick a tier, pay (EUR). */}
        <Route
          path="/camera/start"
          element={
            <Page>
              <CameraStartPage />
            </Page>
          }
        />
        <Route
          path="/blog"
          element={
            <Page>
              <BlogIndexPage />
            </Page>
          }
        />
        <Route
          path="/blog/:slug"
          element={
            <Page>
              <BlogPostPage />
            </Page>
          }
        />
        <Route
          path="/impresszum"
          element={
            <Page>
              <ImprintPage />
            </Page>
          }
        />
        {/* English alias — same component, different URL. Lets EN users
          find the page when they search for "imprint". */}
        <Route
          path="/imprint"
          element={
            <Page>
              <ImprintPage />
            </Page>
          }
        />
        <Route
          path="/login"
          element={
            <Page>
              <RedirectIfAuthed>
                <LoginPage />
              </RedirectIfAuthed>
            </Page>
          }
        />
        <Route path="/register" element={<RegisterRedirect />} />
        <Route path="/unsubscribe/:token" element={<UnsubscribeRedirect />} />
        <Route
          path="/newsletter/confirm/:token"
          element={
            <Page>
              <NewsletterConfirmPage mode="confirm" />
            </Page>
          }
        />
        <Route
          path="/newsletter/unsubscribe/:token"
          element={
            <Page>
              <NewsletterConfirmPage mode="unsubscribe" />
            </Page>
          }
        />
        {/* Post-wedding follow-up emails sent before 2026-07 linked here. */}
        <Route path="/feedback" element={<Navigate to="/app?feedback=1" replace />} />
        <Route
          path="/signup"
          element={
            <Page>
              <RedirectIfAuthed>
                <RegisterPage />
              </RedirectIfAuthed>
            </Page>
          }
        />
        <Route
          path="/forgot-password"
          element={
            <Page>
              <ForgotPasswordPage />
            </Page>
          }
        />
        <Route
          path="/reset-password/:token"
          element={
            <Page>
              <ResetPasswordPage />
            </Page>
          }
        />
        <Route
          path="/verify-email/:token"
          element={
            <Page>
              <VerifyEmailPage />
            </Page>
          }
        />
        <Route
          path="/verify-supplier/:token"
          element={
            <Page>
              <VerifySupplierPage />
            </Page>
          }
        />
        <Route
          path="/vendor/claim/verify/:token"
          element={
            <Page>
              <VendorClaimVerifyPage />
            </Page>
          }
        />
        {/* Accepted-waitlist invite link. The admin "accept" decision mints a
            single-use onboarding token and emails this URL; the page reads the
            token (verify) to prefill the vendor's submitted details, then
            completes into a live vendor account + session. Public + outside the
            vendor shell (the vendor has no account yet). */}
        <Route
          path="/vendor/activate/:token"
          element={
            <Page>
              <VendorActivatePage />
            </Page>
          }
        />
        {/* Admin-provisioned planner activation. Same shape as the vendor
            activate flow: the emailed single-use token is the credential, the
            page collects a password + clickwrap consent and completes into a
            live planner session. Public (the planner can't log in yet). */}
        <Route
          path="/planner/activate/:token"
          element={
            <Page>
              <PlannerActivatePage />
            </Page>
          }
        />
        {/* Post-signup onboarding wizard — outside the VendorShell, role-only
            gate (no verify gate) so a fresh vendor can finish it immediately. */}
        <Route
          path="/vendor/onboarding"
          element={
            <RequireVendorRole>
              <Page>
                <VendorOnboardingPage />
              </Page>
            </RequireVendorRole>
          }
        />
        {/* Vendor workspace — its own shell tree, gated to role='vendor'.
            The public token routes /vendor/activate/:token and
            /vendor/claim/verify/:token are declared ABOVE and stay outside
            the shell. Like /app, one mounted VendorShellLayout keeps the
            header + nav alive across vendor navigation. */}
        <Route
          path="/vendor"
          element={
            <RequireVendorAuth>
              <Suspense fallback={<FullScreenLoader />}>
                <VendorShellLayout />
              </Suspense>
            </RequireVendorAuth>
          }
        >
          <Route
            index
            element={
              <Page>
                <VendorDashboardPage />
              </Page>
            }
          />
          <Route
            path="clients"
            element={
              <Page>
                <VendorClientsPage />
              </Page>
            }
          />
          <Route
            path="clients/:id"
            element={
              <Page>
                <VendorClientDetailPage />
              </Page>
            }
          />
          <Route
            path="listing"
            element={
              <Page>
                <VendorListingPage />
              </Page>
            }
          />
          {/* The couple's-eye view of the vendor's own page (read-only). The
              public page is a locked teaser and /app/suppliers/:id bounces a
              vendor, so this is the only place a vendor sees what couples do. */}
          <Route
            path="listing/preview"
            element={
              <Page>
                <VendorProfilePreviewPage />
              </Page>
            }
          />
          <Route
            path="calendar"
            element={
              <Page>
                <VendorCalendarPage />
              </Page>
            }
          />
          <Route
            path="stats"
            element={
              <Page>
                <VendorStatsPage />
              </Page>
            }
          />
          <Route
            path="reviews"
            element={
              <Page>
                <VendorReviewsPage />
              </Page>
            }
          />
          {/* Billing folded into the settings hub as the Csomag tab; the old
              path keeps working for bookmarks + older in-app links. */}
          <Route path="billing" element={<Navigate to="/vendor/settings/billing" replace />} />
          <Route
            path="settings"
            element={
              <Page>
                <VendorSettingsLayout />
              </Page>
            }
          >
            {/* Each tab gets its own boundary: without one, a lazy tab chunk
                suspends against the parent and the whole settings layout (tab
                strip included) is replaced by the full-screen spinner, so every
                tab switch reads as a page reload rather than a panel swap. */}
            <Route index element={<Navigate to="account" replace />} />
            <Route
              path="account"
              element={
                <Page>
                  <VendorSettingsPage />
                </Page>
              }
            />
            <Route
              path="company"
              element={
                <Page>
                  <VendorSettingsCompany />
                </Page>
              }
            />
            <Route
              path="schedule"
              element={
                <Page>
                  <VendorSettingsSchedule />
                </Page>
              }
            />
            <Route
              path="automations"
              element={
                <Page>
                  <VendorSettingsAutomations />
                </Page>
              }
            />
            <Route
              path="billing"
              element={
                <Page>
                  <VendorBillingPage />
                </Page>
              }
            />
            <Route
              path="data"
              element={
                <Page>
                  <VendorSettingsData />
                </Page>
              }
            />
          </Route>
        </Route>
        <Route
          path="/change-email/:token"
          element={
            <Page>
              <ChangeEmailPage />
            </Page>
          }
        />
        <Route
          path="/invite/:token"
          element={
            <Page>
              <InvitePage />
            </Page>
          }
        />
        <Route
          path="/rsvp"
          element={
            <Page>
              <RsvpCheckinPage />
            </Page>
          }
        />
        <Route
          path="/photos/:token"
          element={
            <Page>
              <GuestPhotoPage />
            </Page>
          }
        />
        {/* The "Try it" QR on /camera: the real guest camera in demo mode.
         *  Shots stay on the phone; nothing hits the API. */}
        <Route
          path="/camera/try"
          element={
            <Page>
              <GuestPhotoPage demo />
            </Page>
          }
        />
        {/* Live quiz game — guests join with no login, scanning the host's QR
         *  or the shared link. :code is the quiz's join code. */}
        <Route
          path="/play/:code"
          element={
            <Page>
              <QuizPlayPage />
            </Page>
          }
        />
        {/* Live prediction markets — sibling of the quiz game above, same "no
         *  login" guest posture, kept at its own /play/markets/:code path so
         *  the two games' join codes can never collide. */}
        <Route
          path="/play/markets/:code"
          element={
            <Page>
              <PlayMarketsPage />
            </Page>
          }
        />
        {/* The venue big screen for the same board: public, read-only, polls
         *  the same lookup a not-yet-joined phone does. */}
        <Route
          path="/play/markets/:code/screen"
          element={
            <Page>
              <MarketsScreenPage />
            </Page>
          }
        />
        <Route
          path="/rsvp/:code"
          element={
            <Page>
              <RsvpPage />
            </Page>
          }
        />
        {/* Legacy `/g/:slug/:code` redirects into the merged
         *  `/w/:slug/:code` so personalised links keep working. The
         *  unified WeddingWebsitePage handles every tier (public,
         *  invited, confirmed) in-place — see Phase 2 of the
         *  Vendégoldal merger. */}
        <Route path="/g/:slug/:code" element={<GuestPageRedirect />} />
        <Route
          path="/w/:slug"
          element={
            <Page>
              <WeddingWebsitePage />
            </Page>
          }
        />
        <Route
          path="/w/:slug/:code"
          element={
            <Page>
              <WeddingWebsitePage />
            </Page>
          }
        />
        <Route
          path="/onboarding"
          element={
            <Page>
              {/* Couple-only wizard. RequireCoupleAuth (not the role-agnostic
                  RequireAuth) so a vendor lands on /vendor and a planner on
                  /app/planner instead of the couple "who's getting married?"
                  form. The verify-bypass path for a fresh unverified couple is
                  preserved — RequireCoupleAuth keeps the same verify gate. */}
              <RequireCoupleAuth>
                <OnboardingWizard />
              </RequireCoupleAuth>
            </Page>
          }
        />
        {/* The invitations + communication center now lives inside the guest
         *  list's "invited" lens. The old address stays as a redirect because
         *  mail already sent links to it. */}
        <Route
          path="/app/invites"
          element={<Navigate to="/app/guests?household=closed&invited=1" replace />}
        />
        {/* All /app/* routes share one mounted AppShellLayout — the parent
         *  Route element renders <AppShell> + <Outlet/>, so the sidebar,
         *  header, and WorkspaceSwitcher stay alive across navigation. Per-
         *  child `<Page>` wrapper keeps the ErrorBoundary per-route so a
         *  render error in one page doesn't unmount the whole shell. */}
        <Route
          path="/app"
          element={
            <RequireCoupleAuth>
              <Suspense fallback={<FullScreenLoader />}>
                <AppShellLayout />
              </Suspense>
            </RequireCoupleAuth>
          }
        >
          <Route
            index
            element={
              <Page>
                <DashboardPage />
              </Page>
            }
          />
          {/* Legacy email links: partner-invite reminders sent before 2026-07
           *  pointed at /app/dashboard#invite-partner; the dashboard is the
           *  /app index. Keep the hash so the anchor still lands. */}
          <Route path="dashboard" element={<DashboardLegacyRedirect />} />
          {/* Admin digest emails link to /app/admin; land on the first
           *  moderation surface instead of the 404 page. */}
          <Route path="admin" element={<Navigate to="/app/admin/suppliers" replace />} />
          <Route
            path="guests"
            element={
              <Page>
                <GuestsPage />
              </Page>
            }
          />
          <Route
            path="budget"
            element={
              <Page>
                <BudgetPage />
              </Page>
            }
          />
          <Route
            path="seating"
            element={
              <Page>
                <SeatingPage />
              </Page>
            }
          />
          <Route
            path="logistics"
            element={
              <Page>
                <LogisticsPage />
              </Page>
            }
          />
          {/* VIP lives under the guest list now; old links land on its section. */}
          <Route path="party" element={<Navigate to="/app/guests#vip" replace />} />
          <Route
            path="schedule"
            element={
              <Page>
                <SchedulePage />
              </Page>
            }
          />
          <Route
            path="timeline"
            element={
              <Page>
                <TimelinePage />
              </Page>
            }
          />
          {/* Canonical path is now `/app/vendors` (matches the public
            `/vendors` route + the new vendor_accounts/listings model
            landed in 3b08afb). The legacy `/app/suppliers` still mounts
            the same page so external links keep working until we replace
            it with a redirect. */}
          <Route
            path="vendors"
            element={
              <Page>
                <SuppliersPage />
              </Page>
            }
          />
          {/* The couple's half of the vendor conversations, plus what they sent,
          live UNDER /app/vendors — reached from the message button in the
          suppliers top row, so the couple meets messages where they meet the
          directory. Two paths, one page: the tabbed list, or one thread. Being
          nested means `matchNavDestination` still credits the Szolgáltatók rail
          row, so messages needs no sidebar entry of its own. */}
          <Route
            path="vendors/compare"
            element={
              <Page>
                <OfferComparePage />
              </Page>
            }
          />
          <Route
            path="vendors/messages"
            element={
              <Page>
                <MessagesPage />
              </Page>
            }
          />
          <Route
            path="vendors/messages/:bookingId"
            element={
              <Page>
                <MessagesPage />
              </Page>
            }
          />
          <Route path="suppliers" element={<Navigate to="/app/vendors" replace />} />
          {/* The outreach inbox is the second tab of /app/vendors/messages — it
          and the vendor replies are one surface. The old destinations redirect
          rather than 404: they are in the rail's visited history, in bookmarks,
          in code comments, and in every backend mail link into a thread. */}
          <Route
            path="outreach"
            element={<Navigate to="/app/vendors/messages?tab=outreach" replace />}
          />
          <Route path="messages" element={<Navigate to="/app/vendors/messages" replace />} />
          <Route path="messages/:bookingId" element={<LegacyMessagesThreadRedirect />} />
          <Route
            path="planning"
            element={
              <Page>
                <PlanningPage />
              </Page>
            }
          />
          {/* The "Döntések" long-tail decision deck, split off Planning's tab
            bar 2026-08-14 into its own door — a different, slower mode than
            the scan-and-tick lists there. No sidebar rail entry on purpose;
            reached via a promoted card on Planning. */}
          <Route
            path="decisions"
            element={
              <Page>
                <DecisionsPage />
              </Page>
            }
          />
          {/* Ask your own agent about the wedding (bring-your-own Anthropic key).
            Reached from the sidebar; the thread lives on the server. */}
          <Route
            path="agents"
            element={
              <Page>
                <AgentsPage />
              </Page>
            }
          />
          <Route
            path="honeymoon"
            element={
              <Page>
                <HoneymoonPage />
              </Page>
            }
          />
          <Route
            path="rate-vendors"
            element={
              <Page>
                <RateVendorsPage />
              </Page>
            }
          />
          <Route
            path="wishlist"
            element={
              <Page>
                <WishlistEditorPage />
              </Page>
            }
          />
          <Route
            path="guest-page"
            element={
              <Page>
                <GuestPageEditorPage />
              </Page>
            }
          />
          {/* Wēddly Games hub — one nav row, one landing page for every game
           *  type. Fans out into the live quiz (games/quiz/*) and the
           *  prediction markets board (games/markets), which used to be two
           *  separate top-level nav rows before this merge. */}
          <Route
            path="games"
            element={
              <Page>
                <GamesHubPage />
              </Page>
            }
          />
          <Route
            path="games/quiz"
            element={
              <Page>
                <QuizListPage />
              </Page>
            }
          />
          <Route
            path="games/quiz/:quizId"
            element={
              <Page>
                <QuizBuilderPage />
              </Page>
            }
          />
          <Route
            path="games/quiz/:quizId/host"
            element={
              <Page>
                <QuizHostPage />
              </Page>
            }
          />
          <Route
            path="games/markets"
            element={
              <Page>
                <MarketsPage />
              </Page>
            }
          />
          {/* Run for the Wedding — the endless runner. A full-screen game
           *  surface (runner.css pins it over the shell); `<Page>` is still
           *  required for its ErrorBoundary + Suspense, so a WebGL failure stays
           *  inside the game instead of blanking the whole app. */}
          <Route
            path="games/runner"
            element={
              <Page>
                <RunnerGamePage />
              </Page>
            }
          />
          {/* Legacy pre-hub URLs — static "quiz"/"markets"/"runner" segments above
           *  rank ahead of these dynamic ones, so only an actual old quiz id
           *  falls through to the redirect. */}
          <Route path="games/:quizId" element={<QuizBuilderLegacyRedirect />} />
          <Route path="games/:quizId/host" element={<QuizHostLegacyRedirect />} />
          <Route path="markets" element={<Navigate to="/app/games/markets" replace />} />
          {/* Legacy URLs from the older split — redirect into the merged
           *  /app/guest-page so existing bookmarks and external links keep
           *  resolving for at least one release after the merger. */}
          <Route path="guest-portal" element={<Navigate to="/app/guest-page" replace />} />
          <Route path="wedding-site" element={<Navigate to="/app/guest-page" replace />} />
          <Route
            path="moodboard"
            element={
              <Page>
                <MoodboardPage />
              </Page>
            }
          />
          {/* Design splits into two sub-pages — guest website vs printable
              cards — sharing DesignPage's state + auto-save (the surface is
              derived from the URL). /app/design redirects to the website tab. */}
          <Route path="design" element={<Navigate to="/app/design/website" replace />} />
          <Route
            path="design/website"
            element={
              <Page>
                <DesignPage />
              </Page>
            }
          />
          <Route
            path="design/print"
            element={
              <Page>
                <DesignPage />
              </Page>
            }
          />
          <Route
            path="media"
            element={
              <Page>
                <MediaPage />
              </Page>
            }
          />
          {/* Legacy /app/profile route — redirects to the new Settings hub.
            Kept so any bookmarks, emailed deep-links, or old in-app
            references (ProfileMenu, WorkspaceSwitcher) keep landing
            users on a working page during the transition window. */}
          <Route path="profile" element={<Navigate to="/app/settings/account" replace />} />
          <Route
            path="settings"
            element={
              <Page>
                <SettingsLayout />
              </Page>
            }
          >
            <Route index element={<Navigate to="account" replace />} />
            <Route path="account" element={<ProfilePage tab="account" />} />
            <Route path="workspace" element={<ProfilePage tab="workspace" />} />
            <Route path="planning" element={<ProfilePage tab="planning" />} />
            <Route path="billing" element={<BillingSettings />} />
            <Route path="data" element={<ProfilePage tab="data" />} />
          </Route>
          <Route
            path="admin/suppliers"
            element={
              <Page>
                <RequireAdmin>
                  <AdminSuppliersPage />
                </RequireAdmin>
              </Page>
            }
          />
          <Route
            path="suppliers/:supplier_id"
            element={
              <Page>
                <RequireAuth>
                  <SupplierDetailPage />
                </RequireAuth>
              </Page>
            }
          />
          {/* Full detail page for a registered planner account (parallel to the
              vendor detail page above; planner accounts aren't listings). */}
          <Route
            path="planners/:plannerUserId"
            element={
              <Page>
                <RequireAuth>
                  <PlannerDetailPage />
                </RequireAuth>
              </Page>
            }
          />
          <Route
            path="admin/users"
            element={
              <Page>
                <RequireAdmin>
                  <AdminUsersPage />
                </RequireAdmin>
              </Page>
            }
          />
          <Route
            path="admin/vendors"
            element={
              <Page>
                <RequireAdmin>
                  <AdminVendorsPage />
                </RequireAdmin>
              </Page>
            }
          />
          <Route
            path="admin/vendor-campaign"
            element={
              <Page>
                <RequireAdmin>
                  <AdminVendorCampaignPage />
                </RequireAdmin>
              </Page>
            }
          />
          <Route
            path="admin/vendor-review-campaign"
            element={
              <Page>
                <RequireAdmin>
                  <AdminVendorReviewCampaignPage />
                </RequireAdmin>
              </Page>
            }
          />
          <Route
            path="admin/campaigns"
            element={
              <Page>
                <RequireAdmin>
                  <AdminCampaignsPage />
                </RequireAdmin>
              </Page>
            }
          />
          <Route
            path="admin/planners"
            element={
              <Page>
                <RequireAdmin>
                  <AdminPlannersPage />
                </RequireAdmin>
              </Page>
            }
          />
          <Route
            path="admin/categories"
            element={
              <Page>
                <RequireAdmin>
                  <AdminCategoriesPage />
                </RequireAdmin>
              </Page>
            }
          />
          <Route
            path="admin/vendor-waitlist"
            element={
              <Page>
                <RequireAdmin>
                  <AdminVendorWaitlistPage />
                </RequireAdmin>
              </Page>
            }
          />
          <Route
            path="admin/planner-waitlist"
            element={
              <Page>
                <RequireAdmin>
                  <AdminPlannerWaitlistPage />
                </RequireAdmin>
              </Page>
            }
          />
          <Route
            path="admin/feedback"
            element={
              <Page>
                <RequireAdmin>
                  <AdminFeedbackPage />
                </RequireAdmin>
              </Page>
            }
          />
          <Route
            path="admin/content-notices"
            element={
              <Page>
                <RequireAdmin>
                  <AdminContentNoticesPage />
                </RequireAdmin>
              </Page>
            }
          />
          <Route
            path="admin/film-codes"
            element={
              <Page>
                <RequireAdmin>
                  <AdminFilmCodesPage />
                </RequireAdmin>
              </Page>
            }
          />
          <Route
            path="admin/reviews"
            element={
              <Page>
                <RequireAdmin>
                  <AdminFlaggedReviewsPage />
                </RequireAdmin>
              </Page>
            }
          />
          <Route
            path="admin/couple-cards"
            element={
              <Page>
                <RequireAdmin>
                  <AdminCoupleCardsPage />
                </RequireAdmin>
              </Page>
            }
          />
          <Route
            path="admin/public-stats"
            element={
              <Page>
                <RequireAdmin>
                  <AdminPublicStatsPage />
                </RequireAdmin>
              </Page>
            }
          />
          <Route
            path="admin/blog"
            element={
              <Page>
                <RequireAdmin>
                  <AdminBlogPage />
                </RequireAdmin>
              </Page>
            }
          />
          <Route
            path="admin/analytics"
            element={
              <Page>
                <RequireAdmin>
                  <AdminAnalyticsPage />
                </RequireAdmin>
              </Page>
            }
          />
          <Route
            path="admin/email-preview"
            element={
              <Page>
                <RequireAdmin>
                  <AdminEmailPreviewPage />
                </RequireAdmin>
              </Page>
            }
          />
          <Route
            path="admin/financial-planner"
            element={
              <Page>
                <RequireAdmin>
                  <AdminFinancialPlannerPage />
                </RequireAdmin>
              </Page>
            }
          />
          <Route
            path="admin/email-list"
            element={
              <Page>
                <RequireAdmin>
                  <AdminEmailListPage />
                </RequireAdmin>
              </Page>
            }
          />
          {/* Unknown /app paths keep the couple chrome (sidebar + header) so a
              mistyped or stale link doesn't dump the user on the public 404. */}
          <Route
            path="*"
            element={
              <Page>
                <NotFoundPage bare homeTo="/app" />
              </Page>
            }
          />
        </Route>
        {/* Planner workspace — separate route tree from the couple /app.
            RequireAuth only (planners must log in and verify email);
            RequireCoupleAuth is not used here because planners ARE the
            intended audience. The shell and features are a stub for Phase 1;
            deeper planner-specific navigation lands in Phase 2. */}
        {/* Planner onboarding wizard — OUTSIDE the shell (full-screen, no nav). */}
        <Route
          path="/app/planner/onboarding"
          element={
            <RequireAuth>
              <Page>
                <PlannerOnboardingPage />
              </Page>
            </RequireAuth>
          }
        />
        {/* Planner workspace — one mounted PlannerShellLayout keeps the header +
            left nav alive across planner navigation; child pages are content-only. */}
        <Route
          path="/app/planner"
          element={
            <RequireAuth>
              <Suspense fallback={<FullScreenLoader />}>
                <PlannerShellLayout />
              </Suspense>
            </RequireAuth>
          }
        >
          <Route
            index
            element={
              <Page>
                <PlannerHomePage />
              </Page>
            }
          />
          <Route
            path="clients"
            element={
              <Page>
                <PlannerClientsPage />
              </Page>
            }
          />
          <Route
            path="clients/:coupleId"
            element={
              <Page>
                <PlannerClientPage />
              </Page>
            }
          />
          <Route
            path="calendar"
            element={
              <Page>
                <PlannerCalendarPage />
              </Page>
            }
          />
          <Route
            path="stats"
            element={
              <Page>
                <PlannerStatsPage />
              </Page>
            }
          />
          <Route
            path="messages"
            element={
              <Page>
                <PlannerMessagesPage />
              </Page>
            }
          />
          <Route
            path="messages/:coupleId"
            element={
              <Page>
                <PlannerMessagesPage />
              </Page>
            }
          />
          <Route
            path="billing"
            element={
              <Page>
                <PlannerBillingPage />
              </Page>
            }
          />
          <Route path="profile" element={<Navigate to="/app/planner/settings/account" replace />} />
          {/* Legacy/guessed dashboard aliases land on the dashboard instead of a 404. */}
          <Route path="overview" element={<Navigate to="/app/planner" replace />} />
          <Route path="dashboard" element={<Navigate to="/app/planner" replace />} />
          <Route path="settings" element={<PlannerSettingsLayout />}>
            <Route index element={<Navigate to="account" replace />} />
            <Route path="account" element={<PlannerSettingsAccount />} />
            <Route path="offerings" element={<PlannerSettingsOfferings />} />
            <Route path="subscription" element={<PlannerSettingsSubscription />} />
            <Route path="data" element={<PlannerSettingsData />} />
          </Route>
          {/* Unknown planner paths keep the planner chrome (sidebar + header)
              so the user doesn't lose app context on a bad link. */}
          <Route
            path="*"
            element={
              <Page>
                <NotFoundPage bare homeTo="/app/planner" />
              </Page>
            }
          />
        </Route>
        <Route
          path="*"
          element={
            <Page>
              <NotFoundPage />
            </Page>
          }
        />
      </Routes>
    </>
  );
}
