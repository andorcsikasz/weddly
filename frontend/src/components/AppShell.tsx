// Authenticated shell: top bar + sidebar (desktop) / bottom tabs (mobile).
import {
  Armchair,
  AtSign,
  Bed,
  CalendarClock,
  Camera,
  ChevronDown,
  ChevronsLeft,
  BookOpen,
  ChevronsRight,
  ClipboardList,
  Coins,
  Compass,
  Flag,
  Gamepad2,
  Gauge,
  Gift,
  Globe,
  Handshake,
  Image as ImageIcon,
  Mail,
  LayoutDashboard,
  LayoutList,
  LineChart,
  Ticket,
  Wallet,
  Layers,
  MessageCircle,
  Crown,
  Moon,
  MoreHorizontal,
  Palette,
  Plane,
  Send,
  Scale,
  ShieldCheck,
  Store,
  Sun,
  UserCog,
  Users,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, NavLink, Outlet, useLocation, useSearchParams } from "react-router-dom";
import type { AdminSidebarBadges } from "@shared/types";
import { useAuth } from "../lib/auth";
import { isCurrentSessionDemo } from "../lib/demoSession";
import { adminUserApi, authApi, plannerApi } from "../lib/endpoints";
import { useCompassVisibility } from "../lib/headerIconIdle";
import { hasExplicitLocale, useT } from "../lib/i18n";
import {
  adoptShareUser,
  markSharePromptSeenLocally,
  type ShareActivity,
  shouldAutoOpenShare,
} from "../lib/share_activity";
import type { ShareSource } from "../lib/share_weddly";
import { useTheme } from "../lib/useTheme";
import { ShareWeddlyDialog } from "./ShareWeddlyDialog";
import { CoachMarks } from "./CoachMarks";
import { FeatureTour } from "./FeatureTour";
import { DemoOverlay } from "./DemoOverlay";
import { NameReviewGate } from "./NameReviewGate";
import { SubscriptionBanner } from "./SubscriptionBanner";
import { VerifyEmailBanner } from "./VerifyEmailBanner";
import { FeedbackDialog } from "./FeedbackDialog";
import { KeyboardShortcutsSheet, useShortcutsHotkey } from "./KeyboardShortcutsSheet";
import { LocaleSwitcher } from "./LocaleSwitcher";
import { NotificationBell } from "./NotificationBell";
import { ProfileMenu } from "./ProfileMenu";
import { Wordmark } from "./Wordmark";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";
import { CollaborationActivityProvider } from "./CollaborationActivity";

/** `group` partitions the sidebar into five logical sections of the wedding
 *  journey, rail top → bottom:
 *   - `default` (Áttekintés alone) — the entry point, no header above it.
 *   - `planning` — the data & decision surfaces (guests, money, vendors,
 *     tasks, gantt). What the couple touches every week.
 *   - `executing` — wedding-day operations: the run-of-show, seating
 *     chart, and the accommodation/transfer board.
 *   - `guest` — the couple-curated surfaces confirmed guests see (wishlist,
 *     guest page, games). Deliberately collapsed by default so the rail
 *     opens on the planning trio.
 *   - `dreaming` — pre-wedding inspiration (moodboard) + post-wedding
 *     follow-up (honeymoon, photo gallery). Time-ordered so it reads as a
 *     before-and-after bookend around the day itself. Collapsed by default
 *     like `guest`.
 *
 *  Every group except `default` is independently collapsible (see
 *  `sectionCollapsed`): its header toggles the group's rows on the
 *  expanded rail, and the choice persists in localStorage. */
type NavGroup = "default" | "planning" | "executing" | "dreaming" | "guest";

type NavItem = {
  to: string;
  labelKey: string;
  tabKey?: string;
  icon: ReactNode;
  group?: NavGroup;
};

const ITEMS: NavItem[] = [
  {
    to: "/app",
    labelKey: "nav.dashboard",
    tabKey: "nav.tab_dashboard",
    icon: <LayoutDashboard size={18} />,
  },
  // Ask your own agent about the wedding (see /app/agents).
  {
    to: "/app/agents",
    labelKey: "agents.nav",
    icon: <MessageCircle size={18} />,
  },
  // ── Planning ──────────────────────────────────────────────────────
  // Workflow order inside the group: people first (guests), then money
  // (budget), then bookings (suppliers), then free-form tasks & gantt.
  // Wedding party: the helpers and special roles (best man, bridesmaids, the
  // konferanszié, the photographer) and where each one stands on being asked.
  // Kept beside Guests: these are people the couple invites to a job, not
  // people they invite to a seat.
  {
    to: "/app/party",
    labelKey: "nav.party",
    icon: <Crown size={18} />,
    group: "planning",
  },
  {
    to: "/app/guests",
    labelKey: "nav.guests",
    tabKey: "nav.tab_guests",
    icon: <Users size={18} />,
    group: "planning",
  },
  {
    to: "/app/budget",
    labelKey: "nav.budget",
    tabKey: "nav.tab_budget",
    icon: <Coins size={18} />,
    group: "planning",
  },
  {
    to: "/app/vendors",
    labelKey: "nav.suppliers",
    tabKey: "nav.tab_suppliers",
    icon: <Store size={18} />,
    group: "planning",
  },
  // Messages have no rail row of their own: the couple's half of the vendor
  // conversations (threads + sent history) lives UNDER /app/vendors, behind the
  // message button in the suppliers top row, so messages stay where the vendor
  // was shortlisted. Landing there keeps the Szolgáltatók rail row highlighted
  // (`matchNavDestination` derives the key from ITEMS). Legacy `/app/messages`
  // deep links from mail redirect to /app/vendors/messages.
  // Free-form planning surface — desktop-only so the mobile bottom nav stays
  // at the 5 core flows. Two tabs inside: tasks + ideas. The wedding-day
  // run-of-show lives on its own page at /app/schedule (richer model + PDF).
  {
    to: "/app/planning",
    labelKey: "nav.planning",
    icon: <ClipboardList size={18} />,
    group: "planning",
  },
  // Gantt-style task timeline still lives at /app/timeline, linked from the
  // Planning page's Tasks-tab tool group — dropped off the sidebar rail
  // 2026-08-14 so Planning is the one door into it rather than two.
  // ── Executing ─────────────────────────────────────────────────────
  // Day-of operations. Schedule lays out the run-of-show, Seating maps
  // the dining room, Logistics covers accommodation + transfers.
  {
    to: "/app/schedule",
    labelKey: "nav.schedule",
    icon: <CalendarClock size={18} />,
    group: "executing",
  },
  // Seating moved off the mobile bottom nav into the "More" sheet — the row
  // now stays at the four core flows (Dashboard / Guests / Budget / Suppliers)
  // plus the More button.
  {
    to: "/app/seating",
    labelKey: "nav.seating",
    icon: <Armchair size={18} />,
    group: "executing",
  },
  // Logistics — accommodation + transfer assignment. Sits right after seating
  // because the workflow is similar (drag guests onto units) and the data it
  // reads (guest list, partner_role) is shared. Desktop-only sidebar like the
  // other late-stage flows; mobile bottom nav stays at the core five.
  {
    to: "/app/logistics",
    labelKey: "nav.logistics",
    icon: <Bed size={18} />,
    group: "executing",
  },
  // ── Guest-facing area ──────────────────────────────────────────────
  // Single merged "Vendégoldal / Guest page" surface. Replaces the older
  // split between the public wedding-site editor and the read-only post-
  // RSVP portal preview — couples now manage both audiences from one
  // page with labelled sections ("public" vs "unlocks after RSVP-yes").
  // /app/wedding-site and /app/guest-portal still resolve via redirects.
  // The couple-curated wishlist sits just above the guest-page entry — it's
  // another thing confirmed guests see on the merged Vendégoldal. Desktop +
  // More-sheet only (no tabKey), like the other secondary guest surfaces.
  {
    to: "/app/wishlist",
    labelKey: "nav.wishlist",
    icon: <Gift size={18} />,
    group: "guest",
  },
  {
    to: "/app/guest-page",
    labelKey: "nav.guest_page",
    icon: <Globe size={18} />,
    group: "guest",
  },
  // Wēddly Games hub — couple builds a live quiz and/or a prediction
  // markets board there, guests play from their phones with no login.
  // Desktop + More-sheet only, same treatment as wishlist and the guest
  // page above. Quiz and markets used to be two separate nav rows; both
  // now live under this one hub (GamesHubPage) at /app/games.
  {
    to: "/app/games",
    labelKey: "nav.games",
    icon: <Gamepad2 size={18} />,
    group: "guest",
  },
  // ── Dreaming + follow-up ──────────────────────────────────────────
  // Time-ordered: Moodboard (pre-wedding inspiration) → Nászút (the
  // immediate post-wedding trip) → Képek (photos that arrive after).
  {
    to: "/app/moodboard",
    labelKey: "nav.moodboard",
    icon: <ImageIcon size={18} />,
    group: "dreaming",
  },
  // Curated visual identity — sits in the inspiration cluster next to the
  // moodboard (inspiration → concrete design system). Desktop sidebar +
  // More-sheet only (no tabKey), so the mobile bottom nav stays at 5 items.
  {
    to: "/app/design",
    labelKey: "nav.design",
    icon: <Palette size={18} />,
    group: "dreaming",
  },
  // Post-wedding "follow-up" entries — desktop sidebar only; bottom mobile
  // nav stays at 5 items via `slice(0, 5)` further down.
  {
    to: "/app/honeymoon",
    labelKey: "nav.honeymoon",
    icon: <Plane size={18} />,
    group: "dreaming",
  },
  {
    to: "/app/media",
    labelKey: "nav.media",
    icon: <Camera size={18} />,
    group: "dreaming",
  },
];

/** Admin nav — replaces the couple-facing rail when the user has flipped
 *  into admin view via the ProfileMenu. Distinct purple styling + striped
 *  texture so admin surfaces read as visually separate from couple pages.
 *
 *  Items are grouped into three IA labelled sections so six equal-weight
 *  rows don't blur the difference between "do work" and "look at numbers":
 *   - `inbox` — badge-bearing moderation queues (suppliers, vendor
 *     waitlist, feedback). What an admin opens the dashboard to clear.
 *   - `accounts` — the three account directories (users, planners,
 *     vendors). Who is on the platform.
 *   - `manage` — taxonomy + content + email config. Stable
 *     edit-when-needed surfaces.
 *   - `insights` — read-only rollups (analytics). Tail of the rail. */
type AdminNavGroup = "inbox" | "accounts" | "manage" | "insights";

/** Maps each admin nav row to the matching `AdminSidebarBadges` key.
 *  Items without a badgeKey never show a red index (e.g. Categories —
 *  admin-edited content with no inbox). */
// `AdminSidebarBadges` still carries `vendor_waitlist` / `planner_waitlist`
// counts; they are absent here because nothing on the rail can wear them any
// more, and a badge key no row uses is a badge nobody sees.
type AdminBadgeKey = "suppliers" | "users" | "planners" | "vendors" | "feedback";
// `group` is re-typed (not intersected) — `NavItem.group` is
// `NavGroup | undefined`, intersecting with `AdminNavGroup | undefined`
// collapses to `never`. `Omit<NavItem, "group">` lets the admin variant
// own that key.
type AdminNavItem = Omit<NavItem, "group"> & {
  badgeKey?: AdminBadgeKey;
  group?: AdminNavGroup;
};

const ADMIN_ITEMS: AdminNavItem[] = [
  // ── Inbox ─────────────────────────────────────────────────────────
  // Badge-bearing moderation queues. Suppliers leads because pending
  // submissions are the single most time-sensitive surface — couples
  // are blocked on approval before their listings appear.
  {
    to: "/app/admin/suppliers",
    labelKey: "admin.nav_suppliers",
    tabKey: "admin.tab_suppliers",
    icon: <ShieldCheck size={18} />,
    badgeKey: "suppliers",
    group: "inbox",
  },
  // The two waitlist queues (Szolgáltatói / Szervezői várólista) used to sit
  // here. Both are off the rail as of 2026-07-30: vendors and planners sign
  // themselves up now, so neither queue has anything to approve. The routes,
  // the pages and their endpoints are untouched and still reachable by URL,
  // which is what keeps the historical entries readable.
  {
    to: "/app/admin/feedback",
    labelKey: "admin.nav_feedback",
    tabKey: "admin.tab_feedback",
    icon: <MessageCircle size={18} />,
    badgeKey: "feedback",
    group: "inbox",
  },
  {
    to: "/app/admin/content-notices",
    labelKey: "admin.nav_content_notices",
    icon: <Scale size={18} />,
    group: "inbox",
  },
  {
    to: "/app/admin/reviews",
    labelKey: "admin.nav_reviews",
    // no tabKey — goes to the phone More sheet
    icon: <Flag size={18} />,
    group: "inbox",
  },
  {
    to: "/app/admin/couple-cards",
    labelKey: "admin.nav_couple_cards",
    // no tabKey — goes to the phone More sheet
    icon: <Layers size={18} />,
    group: "inbox",
  },
  // ── Accounts ──────────────────────────────────────────────────────
  // The three account directories — who is on the platform.
  {
    to: "/app/admin/users",
    labelKey: "admin.nav_users",
    tabKey: "admin.tab_users",
    icon: <UserCog size={18} />,
    badgeKey: "users",
    group: "accounts",
  },
  {
    to: "/app/admin/planners",
    labelKey: "admin.nav_planners",
    // no tabKey — goes to the phone More sheet
    icon: <Handshake size={18} />,
    badgeKey: "planners",
    group: "accounts",
  },
  {
    to: "/app/admin/vendors",
    labelKey: "admin.nav_vendors",
    // no tabKey — goes to the phone More sheet
    icon: <Store size={18} />,
    badgeKey: "vendors",
    group: "accounts",
  },
  // ── Manage ────────────────────────────────────────────────────────
  // Taxonomy + content + email config. Stable surfaces, edited as needed.
  // Both vendor-outreach consoles (claim-invite + review-collection) live
  // behind ONE row that opens /app/admin/campaigns, which tabs between them.
  // Keeps the rail from carrying two near-identical "…kampány" rows.
  {
    to: "/app/admin/campaigns",
    labelKey: "admin.nav_campaigns",
    // no tabKey, goes to the phone More sheet
    icon: <Send size={18} />,
    group: "manage",
  },
  {
    to: "/app/admin/categories",
    labelKey: "admin.nav_taxonomy",
    // no tabKey — goes to the phone More sheet
    icon: <LayoutList size={18} />,
    group: "manage",
  },
  {
    to: "/app/admin/blog",
    labelKey: "admin.nav_blog",
    // no tabKey — goes to the phone More sheet
    icon: <BookOpen size={18} />,
    group: "manage",
  },
  {
    to: "/app/admin/email-preview",
    labelKey: "admin.nav_email_preview",
    // no tabKey — goes to the phone More sheet
    icon: <Mail size={18} />,
    group: "manage",
  },
  {
    to: "/app/admin/film-codes",
    labelKey: "admin.nav_film_codes",
    // no tabKey, goes to the phone More sheet
    icon: <Ticket size={18} />,
    group: "manage",
  },
  {
    to: "/app/admin/email-list",
    labelKey: "admin.nav_email_list",
    // no tabKey — goes to the phone More sheet
    icon: <AtSign size={18} />,
    group: "manage",
  },
  // ── Insights ──────────────────────────────────────────────────────
  // Read-only rollups. Tail of the rail so moderation surfaces lead.
  {
    to: "/app/admin/analytics",
    labelKey: "admin.nav_analytics",
    tabKey: "admin.tab_analytics",
    icon: <LineChart size={18} />,
    group: "insights",
  },
  {
    to: "/app/admin/financial-planner",
    labelKey: "admin.nav_financial_planner",
    icon: <Wallet size={18} />,
    group: "insights",
  },
  {
    to: "/app/admin/public-stats",
    labelKey: "admin.nav_public_stats",
    // no tabKey — goes to the phone More sheet
    icon: <Gauge size={18} />,
    group: "insights",
  },
];

/** Longest nav destination that owns `pathname`, or null for a route that
 *  isn't in the rail at all (/app/profile, /app/onboarding …). Longest-match
 *  so a nested route (/app/vendors/12) credits its parent entry, while
 *  neighbours that share a prefix in text only (/app/guests vs
 *  /app/guest-page) never credit each other. */
function matchNavDestination(pathname: string): string | null {
  let best: string | null = null;
  for (const item of ITEMS) {
    // The dashboard is the one exact-match entry — every /app/* path would
    // otherwise be "inside" it.
    if (item.to === "/app") {
      if (pathname === "/app") return "/app";
      continue;
    }
    if (pathname === item.to || pathname.startsWith(`${item.to}/`)) {
      if (best === null || item.to.length > best.length) best = item.to;
    }
  }
  return best;
}

/** Which parts of the workspace this couple has actually opened.
 *
 *  The rail mutes a destination the couple has never visited and marks it with
 *  a small dot, so the sidebar doubles as a map of what is still unexplored —
 *  the point being that half of Weddly's surfaces (seating, logistics, design,
 *  wishlist) are never discovered otherwise. Landing on a page is what clears
 *  it: no "dismiss", no counter.
 *
 *  State is optimistic and union-only. The write is fire-and-forget because a
 *  failed one costs a dot that reappears on the next device, not correctness. */
function useExploredNav(enabled: boolean): Set<string> {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const [visited, setVisited] = useState<Set<string>>(() => new Set(user?.visited_nav ?? []));
  const accountRef = useRef<number | null>(user?.id ?? null);

  // Adopt whatever the server knows. A different account replaces the set; the
  // same account MERGES, so an optimistic mark made while /api/auth/me was
  // still in flight doesn't get rolled back by the stale response.
  useEffect(() => {
    const fromServer = user?.visited_nav ?? [];
    const accountId = user?.id ?? null;
    setVisited((prev) => {
      if (accountRef.current !== accountId) {
        accountRef.current = accountId;
        return new Set(fromServer);
      }
      const next = new Set(prev);
      for (const path of fromServer) next.add(path);
      return next.size === prev.size ? prev : next;
    });
  }, [user]);

  useEffect(() => {
    if (!enabled || !user) return;
    const destination = matchNavDestination(pathname);
    if (!destination || visited.has(destination)) return;
    setVisited((prev) => new Set(prev).add(destination));
    void authApi.markNavVisited(destination).catch(() => {
      /* offline or a lapsed session — the local set still hides the dot for
         this session, and the server re-asserts on the next /api/auth/me */
    });
  }, [enabled, pathname, user, visited]);

  return visited;
}

export function AppShell({ children }: { children: ReactNode }) {
  const { t } = useT();
  const location = useLocation();
  const mainRef = useRef<HTMLElement | null>(null);
  const { user } = useAuth();
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  // Global `?` hotkey + the small header trigger both write to this state.
  // Hidden entirely on touch widths via the matchMedia gate inside the hook,
  // so the modal can't ambush a mobile user who pairs a Bluetooth keyboard.
  const { open: shortcutsOpen, setOpen: setShortcutsOpen } = useShortcutsHotkey();
  // Bottom-nav "More" sheet — surfaces the flows that didn't make the 4-tab
  // cut (Planning, Schedule, Seating, Honeymoon, Moodboard, Media). Admin
  // view uses the same sheet for its secondary items.
  const [moreOpen, setMoreOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  // ── Header icon decluttering ──────────────────────────────────────────
  // Bell, language and compass each have their own rule for when they earn a
  // permanent header slot vs. living inside the profile menu instead — see
  // NotificationBell's `headerVisible` prop and lib/headerIconIdle.ts.
  // `notifUnread` starts `null` (unknown) rather than 0 so the bell defaults
  // to the header slot until the first poll actually confirms there's
  // nothing new — hiding a real badge during that first round-trip would be
  // worse than a one-tick-late demotion.
  const [notifUnread, setNotifUnread] = useState<number | null>(null);
  const [notifOpen, setNotifOpen] = useState(false);
  const showBell = notifUnread === null || notifUnread > 0;
  const showLanguage = hasExplicitLocale();
  const { visible: showCompass, markUsed: markCompassUsed } = useCompassVisibility();
  // Share-Weddly prompt. `shareSource` decides the analytics dimension AND
  // whether the trigger counters mean anything, so it's state rather than a
  // constant on the component.
  const [shareOpen, setShareOpen] = useState(false);
  const [shareSource, setShareSource] = useState<ShareSource>("profile_dropdown");
  const [shareActivity, setShareActivity] = useState<ShareActivity | null>(null);
  // Auto-close on route change so navigating to a sheet item dismisses it.
  useEffect(() => {
    setMoreOpen(false);
  }, [location.pathname]);
  // Auto-close on resize too: the sheet's grid reflows with the viewport, so
  // a tap aimed mid-resize can land on whichever item slid under the pointer.
  useEffect(() => {
    if (!moreOpen) return;
    const close = () => setMoreOpen(false);
    window.addEventListener("resize", close);
    return () => window.removeEventListener("resize", close);
  }, [moreOpen]);
  // Deep link from the post-wedding follow-up email: `/app?feedback=1` opens
  // the feedback dialog directly. Strip the param afterwards so refresh /
  // back-button doesn't re-trigger the modal.
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    if (searchParams.get("feedback") !== "1") return;
    setFeedbackOpen(true);
    const next = new URLSearchParams(searchParams);
    next.delete("feedback");
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);
  // Track previous auth state so we only fire the localStorage sweep on
  // the user → null transition (sign-out), not on the initial null-loading
  // pass that happens before /api/auth/me resolves.
  const prevUserId = useRef<number | null>(null);

  // ── Admin sidebar badges ──────────────────────────────────────────────
  // Poll the aggregate-counts endpoint every 30s while an admin is signed
  // in. Powers the small red index next to each admin nav item — see
  // ADMIN_ITEMS' `badgeKey` mapping. Skipped entirely for non-admin users
  // so no needless requests fire on the couple-facing rail.
  const [adminBadges, setAdminBadges] = useState<AdminSidebarBadges | null>(null);
  useEffect(() => {
    if (!user?.is_admin || !location.pathname.startsWith("/app/admin")) {
      setAdminBadges(null);
      return;
    }
    let cancelled = false;
    const fetchBadges = () => {
      adminUserApi
        .sidebarBadges()
        .then((b) => {
          if (!cancelled) setAdminBadges(b);
        })
        .catch(() => {
          /* badge is non-critical — fail silently */
        });
    };
    fetchBadges();
    const interval = setInterval(fetchBadges, 30_000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [user?.is_admin, location.pathname]);

  // ── Instagram-style "section seen" ping ───────────────────────────────
  // When the admin navigates into one of /app/admin/{suppliers|users|
  // vendor-waitlist|feedback}, stamp the watermark so the badge clears on
  // the next poll. We also optimistically zero the local badge so the
  // red dot disappears the moment the page loads (no 30s wait). Section
  // mapping mirrors ADMIN_ITEMS' `badgeKey`.
  useEffect(() => {
    if (!user?.is_admin) return;
    let section: "suppliers" | "users" | "planners" | "vendors" | "feedback" | null = null;
    if (location.pathname.startsWith("/app/admin/suppliers")) section = "suppliers";
    else if (location.pathname.startsWith("/app/admin/users")) section = "users";
    // `/app/admin/vendor-waitlist` is still routed, and it shares a prefix with
    // `/app/admin/vendors`, so it has to be excluded explicitly: without this a
    // visit to the retired waitlist page would stamp the VENDORS watermark and
    // clear a badge for a queue the admin never looked at.
    else if (location.pathname.startsWith("/app/admin/vendor-waitlist")) section = null;
    else if (location.pathname.startsWith("/app/admin/planners")) section = "planners";
    else if (location.pathname.startsWith("/app/admin/vendors")) section = "vendors";
    else if (location.pathname.startsWith("/app/admin/feedback")) section = "feedback";
    if (!section) return;
    // Optimistic zero — the server roundtrip will catch up in <100ms.
    setAdminBadges((cur) => (cur ? { ...cur, [section as string]: 0 } : cur));
    void adminUserApi.markSectionSeen(section).catch(() => {
      /* non-critical — the next 30s poll re-syncs from the server */
    });
  }, [user?.is_admin, location.pathname]);

  // ── Warm-dark mode toggle ────────────────────────────────────────────
  // Shared with the other shells via `localStorage["weddly.theme"]` (see
  // lib/useTheme.ts), so toggling on the landing carries into /app and vice
  // versa. /app defaults to dark when the user has never expressed a
  // preference.
  const [theme, setTheme] = useTheme("dark");

  // ── Sidebar collapse toggle ──────────────────────────────────────────
  // Desktop-only. When collapsed, the rail narrows to an icon strip and
  // labels become hover tooltips — useful on smaller laptops where the
  // 256px rail crowds the main content. Persisted to localStorage so the
  // choice survives reloads and route changes.
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return window.localStorage.getItem("weddly.sidebar.collapsed") === "1";
  });
  useEffect(() => {
    try {
      window.localStorage.setItem("weddly.sidebar.collapsed", sidebarCollapsed ? "1" : "0");
    } catch {
      /* localStorage blocked — preference just won't persist */
    }
  }, [sidebarCollapsed]);

  // ── Per-section collapse ─────────────────────────────────────────────
  // Each sidebar section (plan / the day / for guests / inspiration &
  // memories) can be independently collapsed so the rail opens on the
  // planning trio. Persisted to localStorage like `sidebarCollapsed`.
  // "For guests" and "Inspiration & memories" ship collapsed by default —
  // the couple expands them when (and only when) they want them.
  const DEFAULT_COLLAPSED_SECTIONS: Record<NavGroup, boolean> = {
    default: false,
    planning: false,
    executing: false,
    guest: true,
    dreaming: true,
  };
  const [sectionCollapsed, setSectionCollapsed] = useState<Record<NavGroup, boolean>>(() => {
    if (typeof window === "undefined") return DEFAULT_COLLAPSED_SECTIONS;
    try {
      const raw = window.localStorage.getItem("weddly.sidebar.sections");
      if (!raw) return DEFAULT_COLLAPSED_SECTIONS;
      const parsed = JSON.parse(raw) as Partial<Record<NavGroup, boolean>>;
      return { ...DEFAULT_COLLAPSED_SECTIONS, ...parsed };
    } catch {
      return DEFAULT_COLLAPSED_SECTIONS;
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem("weddly.sidebar.sections", JSON.stringify(sectionCollapsed));
    } catch {
      /* localStorage blocked — preference just won't persist */
    }
  }, [sectionCollapsed]);
  // Landing on a page inside a collapsed section auto-expands it, so a deep
  // link or a direct URL never hides the row the user is standing on. The
  // dependency list is deliberately `location.pathname` only: a manual
  // collapse of the group the user is currently inside stays collapsed.
  // Admin routes share the same `sectionCollapsed` bucket under their own
  // group names (inbox/accounts/manage/insights — see `AdminNavGroup`), so
  // they need their own lookup: `matchNavDestination` only ever walks the
  // couple-facing `ITEMS`, and never matches an `/app/admin/*` path.
  useEffect(() => {
    if (location.pathname.startsWith("/app/admin")) {
      const active = ADMIN_ITEMS.find(
        (i) => location.pathname === i.to || location.pathname.startsWith(`${i.to}/`),
      );
      const activeGroup = active?.group;
      if (!activeGroup) return;
      setSectionCollapsed((cur) =>
        cur[activeGroup as NavGroup] ? { ...cur, [activeGroup]: false } : cur,
      );
      return;
    }
    const destination = matchNavDestination(location.pathname);
    if (!destination) return;
    const activeGroup = (ITEMS.find((i) => i.to === destination) ?? null)?.group;
    if (!activeGroup || activeGroup === "default") return;
    setSectionCollapsed((cur) => (cur[activeGroup] ? { ...cur, [activeGroup]: false } : cur));
  }, [location.pathname]);

  // ── Workspace handoff cleanup ────────────────────────────────────────
  // When the user signs out, wipe every `weddly.*` localStorage key so
  // the next person on this device doesn't inherit the previous tenant's
  // local prefs (saved suppliers, onboarding draft, dismissed banners).
  // The session token itself is cleared by `setSession(null)` in
  // AuthProvider; this just sweeps the rest. `weddly.locale` survives:
  // the UI language is a device preference, not tenant data, and wiping
  // it flipped explicit-HU users back to English after every demo/logout.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (prevUserId.current !== null && user === null) {
      try {
        const keys: string[] = [];
        for (let i = 0; i < localStorage.length; i += 1) {
          const k = localStorage.key(i);
          // `weddly.device` survives alongside the locale: it identifies the
          // MACHINE, not the tenant. Wiping it would mint a fresh id on every
          // sign-out, so signing back in on your own laptop would look like a
          // brand-new device and fire a security mail every single time.
          // `weddly.share.v1` survives too: it holds nothing but a user id and
          // two counters, it self-resets when a DIFFERENT account adopts it
          // (see lib/share_activity.ts), and wiping it would restart the
          // share-prompt countdown from zero after every sign-out — so a user
          // who logs out regularly would be walked toward the prompt forever.
          if (
            k &&
            k.startsWith("weddly.") &&
            k !== "weddly.token" &&
            k !== "weddly.locale" &&
            k !== "weddly.device" &&
            k !== "weddly.share.v1"
          ) {
            keys.push(k);
          }
        }
        keys.forEach((k) => localStorage.removeItem(k));
      } catch {
        /* localStorage blocked in some embeds — fail soft */
      }
    }
    prevUserId.current = user?.id ?? null;
  }, [user]);

  // ── Route-change focus management ────────────────────────────────────
  // SR users land in the new content rather than reading the chrome again.
  // We only move focus if no other element has explicitly taken it (e.g.
  // a deep-link autofocused input). Skipping the very first paint keeps
  // initial-load behaviour quiet.
  const firstRoute = useRef(true);
  useEffect(() => {
    if (firstRoute.current) {
      firstRoute.current = false;
      return;
    }
    const el = mainRef.current;
    if (!el) return;
    // If an input/button in the new route grabbed focus during mount, leave it.
    if (
      document.activeElement &&
      document.activeElement !== document.body &&
      el.contains(document.activeElement)
    ) {
      return;
    }
    el.focus({ preventScroll: true });
  }, [location.pathname]);

  // View mode is derived from the URL: `/app/admin/*` paths flip the entire
  // shell into admin view (purple rail, admin-only nav). The ProfileMenu
  // exposes a single toggle to enter or exit this view. We only show the
  // admin rail when the user is actually an admin — otherwise a stray
  // /app/admin URL would render the admin chrome around a redirect.
  const inAdminView = user?.is_admin === true && location.pathname.startsWith("/app/admin");

  // ── Share-Weddly prompt: the one automatic showing ───────────────────
  // Fires at most once per ACCOUNT (`users.share_prompt_seen_at`, mirrored to
  // localStorage), on the third session or after three planning edits — never
  // in the first session, so it can't land on a couple who just registered.
  // Anyone who wants it again finds it in the profile dropdown.
  //
  // Deliberate exclusions: the admin view (we're moderating, not planning),
  // demo sessions (a throwaway workspace has no one to refer), and users
  // without a workspace yet (mid-onboarding).
  useEffect(() => {
    if (!user) {
      setShareActivity(null);
      return;
    }
    const activity = adoptShareUser(user.id);
    setShareActivity(activity);

    if (inAdminView) return;
    if (user.user_type !== "couple" || user.couple_id === null) return;
    if (isCurrentSessionDemo()) return;
    if (!shouldAutoOpenShare(activity, user.share_prompt_seen_at !== null)) return;

    // Short delay so the prompt arrives after the workspace has painted rather
    // than on top of a half-rendered dashboard.
    const timer = window.setTimeout(() => {
      setShareSource("automatic_popup");
      setShareOpen(true);
      // Latch immediately on SHOW, not on dismiss: whether they share, copy,
      // close, or navigate away mid-modal, the automatic ask is spent.
      markSharePromptSeenLocally();
      void authApi.markSharePromptSeen().catch(() => {
        // Offline or a failed write — the local mirror still suppresses it on
        // this device, and /api/auth/me will re-assert the server's null on
        // the next device. Asking twice is the acceptable failure here;
        // blocking the UI on an analytics-grade write is not.
      });
    }, 1200);
    return () => window.clearTimeout(timer);
    // `inAdminView` is derived from the pathname, so this re-checks on
    // navigation — which is what lets an admin drop back into couple view and
    // still receive the prompt.
  }, [user, inAdminView]);

  // A camera-only account (User.camera_only) came for one wedding film, so its
  // workspace is the film page and nothing of the planner around it.
  const cameraOnly = !inAdminView && user?.camera_only === true;
  const coupleItems = cameraOnly
    ? ITEMS.filter((item) => item.to === "/app/media").map((item) => ({
        ...item,
        // Its one destination also earns a phone tab, or the bar would be empty.
        tabKey: item.tabKey ?? item.labelKey,
      }))
    : ITEMS;
  const displayItems = inAdminView ? ADMIN_ITEMS : coupleItems;

  // The explore nudge is for couples in their own workspace. A planner sitting
  // in a client's workspace and an admin in the moderation rail would otherwise
  // carry dots they have no reason to clear.
  const nudgeExplore = !inAdminView && user?.user_type === "couple" && !cameraOnly;
  const explored = useExploredNav(nudgeExplore);
  // The dashboard is never marked: it is where every session lands, so a dot on
  // it would nudge nobody — and it is the one row the floating collapse toggle
  // sits on top of.
  const isUnexplored = (to: string) => nudgeExplore && to !== "/app" && !explored.has(to);
  // Phone: the "More" button inherits a dot when anything behind it is still
  // unexplored — the sheet is where most of the undiscovered surfaces live.
  const moreHasUnexplored =
    !inAdminView && ITEMS.some((item) => !item.tabKey && isUnexplored(item.to));

  return (
    // `overflow-x-clip` clamps any stray-wide descendant at the viewport edge so
    // the workspace can't horizontally bleed and trigger mobile shrink-to-fit
    // (the "el van csúszva" header/content misalignment). `clip` (not `hidden`)
    // keeps overflow-y visible, so it never establishes a scroll container —
    // the sticky header/sidebar and fixed bottom nav stay anchored, and the
    // page's intentional horizontal scrollers keep their own overflow-x-auto.
    <div className="min-h-full overflow-x-clip">
      <a
        href="#main-content"
        className="sr-only rounded-md bg-ink-900 px-3 py-2 text-sm font-medium text-paper-100 focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:outline-none focus:ring-2 focus:ring-ink-500 focus:ring-offset-2 dark:bg-paper-100 dark:text-umber-900 dark:focus:ring-blush-400"
      >
        {t("landing.skip_to_main")}
      </a>
      {/* Demo workspaces (`is_demo = 1`) render a sticky banner + a 3-minute
          conversion nudge popup. Component no-ops for real couples. */}
      <DemoOverlay />
      {/* Unverified-email banner — only renders when the user opted into
          "continue with limited access" from VerifyEmailGate. Reads the
          same sessionStorage flag the gate writes. */}
      <VerifyEmailBanner />
      {/* Read-only billing banner — renders only when the couple's free
          period has lapsed and they aren't subscribed. No-ops otherwise. */}
      {/* No planner subscription behind a camera-only account, so no
          subscription banner either: its film is paid for on its own. */}
      {!cameraOnly && <SubscriptionBanner />}
      {/* Placeholder partner names ("x & y"): a notice band with the deadline,
          and a blocking card once that deadline has passed. No-ops for the
          ~92% of workspaces that were never flagged. */}
      <NameReviewGate />
      {/* Planner-mode banner — shown when a planner has entered a client
          workspace (couple_id set). Lets them exit back to /app/planner. */}
      {user?.user_type === "planner" && user.couple_id != null && (
        <div className="flex items-center justify-between bg-sage-600 px-4 py-2 text-sm text-white sm:px-6">
          <span className="font-medium">{t("planner_home.viewing_client")}</span>
          <button
            type="button"
            className="rounded px-2 py-0.5 text-xs font-medium transition-colors hover:bg-sage-700"
            onClick={() => {
              void plannerApi.exit().then(() => {
                window.location.assign("/app/planner");
              });
            }}
          >
            {t("planner_home.back_to_planner")}
          </button>
        </div>
      )}
      <div className="flex">
        {/*
         * Sidebar visibility:
         *   - Phone (<768px): hidden — bottom-nav is the spatial nav.
         *   - Tablet (768–1023px): `md:flex md:w-14` icon-only rail so iPad
         *     portrait keeps a sidebar (previously dead — `hidden lg:block`
         *     plus `lg:hidden` bottom-nav left analytics unreachable).
         *   - Laptop+ (≥1024px): expands to `w-56` (still wide enough for the
         *     longest section header, e.g. "INSPIRÁCIÓ ÉS EMLÉKEK", to sit on
         *     one line without clipping — trimmed from w-64 to drop the dead
         *     space to the right of the content), or stays `w-14` when
         *     the user has explicitly collapsed it. `sidebarCollapsed` only
         *     applies at lg+ — below that the rail is icon-only regardless.
         *
         * The rail is permanently dark — independent of the app's own
         * light/dark toggle — which is what lets its coloring run unbroken
         * from the viewport's top-left corner. It's `sticky top-0 h-screen`
         * (rather than the header's separate sticky bar) so the wordmark
         * and nav both stay pinned to the viewport as the page scrolls. Every
         * nav row/toggle color below is the value that used to apply only
         * under `dark:` before this — folded to unconditional now that the
         * rail no longer follows the toggle.
         *
         * Flat `umber-950`, not a gradient: the earlier `umber-800 → 950`
         * wash read as warm brown near the top rather than black. `rounded-r`
         * softens the two corners that actually show (the rail is flush with
         * the viewport's left/top/bottom edges, so only the seam against the
         * content pane is ever visible).
         */}
        <aside
          className={`hidden shrink-0 sticky top-0 h-screen flex-col rounded-r-2xl bg-umber-950 transition-[width] duration-300 ease-in-out md:flex md:w-14 ${
            sidebarCollapsed ? "lg:w-14" : "lg:w-56"
          }`}
        >
          {/* Brand mark — lives at the top of the rail (the header no longer
              carries it) so the dark coloring reaches the page's true
              top-left corner instead of starting below a separate light
              header strip. Hidden at md (icon-only tablet rail) and when
              collapsed at lg+: the wide-tracked wordmark has no icon-only
              fallback, so it disappears the same way every nav label does in
              those states rather than clipping mid-letter. */}
          <div className="flex h-[68px] shrink-0 items-center overflow-hidden border-b border-umber-800 px-4">
            <Link
              to={user ? "/app" : "/"}
              className={`hidden items-center text-paper-50 transition-colors hover:text-blush-300 ${
                sidebarCollapsed ? "" : "lg:inline-flex"
              }`}
            >
              <Wordmark size="sm" />
            </Link>
          </div>
          {/* Bound the rail to the viewport so the full nav (15 links + 4
              section headers) is reachable in one screen — it scrolls inside
              itself on short laptops instead of running off the bottom. The
              tightened row rhythm below keeps it scrollbar-free on most
              displays. `min-h-0` lets the inner nav shrink so overflow works.
              `lg:w-full` fills the expanded rail so the floating collapse
              toggle (`absolute right-2`, positioned against this box) keeps a
              stable offset from the panel's right edge — without it the column
              shrinks to its content width and the toggle crowds the
              "Áttekintés" label. Kept off at md so the tablet icon rail stays
              content-width/centered. */}
          {/* Positioning wrapper — the aside itself is now the sticky,
              viewport-height element (above), so this only needs `relative`:
              it's the containing block that pins the floating collapse
              toggle below, and `flex-1 min-h-0` fills the rest of the rail's
              height under the brand-mark row. */}
          <div className="relative flex min-h-0 flex-1 flex-col lg:w-full">
            {/* Collapse toggle — same affordance in both couple and admin
                views. When expanded it floats over the first row's right side
                (absolute, out of flow) so it stops reserving a whole row — the
                first nav item rises to the top. The wrapper spans that first
                row's full height (`top-0 h-8`) and centers the button
                (`items-center`), so the disc reads as an endcap vertically
                centered on the "Áttekintés" bar rather than nudged up against
                its top. `right-4` insets it from the edge so it clears the
                inner box's scrollbar + corner. When collapsed it keeps a small
                centered in-flow row (a top-right float would collide with the
                first icon). Hidden on tablet (md) because the rail is forced
                icon-only there — nothing to collapse into. */}
            <div
              className={`hidden lg:flex ${
                sidebarCollapsed
                  ? "justify-center pb-1"
                  : "lg:absolute lg:right-4 lg:top-0 lg:z-20 lg:h-8 lg:items-center lg:justify-end"
              }`}
            >
              <button
                type="button"
                onClick={() => setSidebarCollapsed((v) => !v)}
                aria-label={t(sidebarCollapsed ? "nav.sidebar_expand" : "nav.sidebar_collapse")}
                title={t(sidebarCollapsed ? "nav.sidebar_expand" : "nav.sidebar_collapse")}
                aria-expanded={!sidebarCollapsed}
                className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-umber-700 bg-umber-800/95 text-paper-300 shadow-sm backdrop-blur-sm transition-colors hover:border-umber-600 hover:bg-umber-700 hover:text-paper-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-paper-400 focus-visible:ring-offset-1"
              >
                {sidebarCollapsed ? (
                  <ChevronsRight size={12} aria-hidden="true" />
                ) : (
                  <ChevronsLeft size={12} aria-hidden="true" />
                )}
              </button>
            </div>
            {/* Scroll box — the actual overflow container, kept separate from
                the sticky wrapper above so its scrollbar never overlaps the
                floating toggle. `flex-1 min-h-0` lets it fill the rail and
                scroll on short viewports. */}
            <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto [scrollbar-width:thin]">
              {inAdminView ? (
                <nav className="flex flex-col gap-0.5">
                  {/* "Admin" eyebrow — only renders in the fully-expanded rail.
                    Hidden at md (icon-only) and at lg+ when the user has
                    collapsed the rail, matching SidebarGroupHeader behaviour. */}
                  {!sidebarCollapsed && (
                    <div className="hidden items-center gap-1.5 px-2 pb-1.5 pt-1 text-[10px] font-semibold uppercase tracking-wide text-neutral-300 lg:flex">
                      <ShieldCheck size={11} aria-hidden="true" />
                      {t("admin.nav_label")}
                    </div>
                  )}
                  {(() => {
                    // Render admin items in declaration order, injecting a thin
                    // `.eyebrow`-styled subhead whenever the `group` field flips.
                    // Subheads only render in the fully-expanded rail; tablet
                    // (icon-only) + collapsed laptop get a quiet hairline divider
                    // so the grouping is still readable without labels.
                    let lastGroup: AdminNavGroup | null = null;
                    return displayItems.map((item) => {
                      const adminItem = item as AdminNavItem;
                      const itemGroup = adminItem.group ?? null;
                      const showHeader = itemGroup !== null && itemGroup !== lastGroup;
                      const isFirstGroupHeader = lastGroup === null;
                      lastGroup = itemGroup;
                      const badgeKey = adminItem.badgeKey;
                      const badgeCount = badgeKey && adminBadges ? adminBadges[badgeKey] : 0;
                      return (
                        <div key={item.to}>
                          {showHeader && itemGroup && (
                            <AdminSidebarGroupHeader
                              label={t(`admin.nav_group_${itemGroup}`)}
                              collapsed={sidebarCollapsed}
                              isFirst={isFirstGroupHeader}
                            />
                          )}
                          <AdminSideLink
                            to={item.to}
                            icon={item.icon}
                            label={t(item.labelKey)}
                            collapsed={sidebarCollapsed}
                            badgeCount={badgeCount}
                          />
                        </div>
                      );
                    });
                  })()}
                </nav>
              ) : (
                <nav className="flex flex-col gap-0">
                  {(() => {
                    // Render items as five sections (group), each headed by a
                    // toggleable SidebarGroupHeader. `default` (the dashboard)
                    // has no header — it is the entry point. A section whose
                    // header is collapsed hides its rows; the header itself
                    // stays put (fixed height, same place in both rail
                    // states), so toggling never reflows the icons beneath.
                    const sections: { group: NavGroup; items: NavItem[] }[] = [];
                    for (const item of displayItems) {
                      const group: NavGroup = (item as NavItem).group ?? "default";
                      const last = sections[sections.length - 1];
                      if (last && last.group === group) last.items.push(item as NavItem);
                      else sections.push({ group, items: [item as NavItem] });
                    }
                    // One top-to-bottom counter for the rail-expand label
                    // stagger: each row's label waits a beat longer than the
                    // one above it, so the labels walk in instead of popping
                    // at once (see `labelDelay` in `SideLink`).
                    let labelCursor = 0;
                    return sections.map(({ group, items }) => {
                      const open = !sectionCollapsed[group];
                      return (
                        <div key={group}>
                          {group !== "default" && (
                            <SidebarGroupHeader
                              label={t(`nav.group_${group}`)}
                              collapsed={sidebarCollapsed}
                              isOpen={open}
                              onToggle={() =>
                                setSectionCollapsed((cur) => ({ ...cur, [group]: !cur[group] }))
                              }
                            />
                          )}
                          {/* Section rows stay MOUNTED so toggling can animate
                              instead of snapping. `grid-template-rows` tweens
                              the height (0fr ↔ 1fr) while the body fades; the
                              rows inside cascade in on open via per-row delay.
                              The delay is dropped on close so they recede
                              together. `aria-hidden` + pointer-events keep a
                              closed section out of reach for keyboard + SR. */}
                          <div
                            className={`grid overflow-hidden transition-[grid-template-rows,opacity] duration-300 ease-in-out ${
                              open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
                            }`}
                            aria-hidden={!open}
                          >
                            <div className={`min-h-0 ${open ? "" : "pointer-events-none"}`}>
                              <div className="flex flex-col">
                                {items.map((item, i) => {
                                  const delay = Math.min(labelCursor * 10, 120);
                                  labelCursor += 1;
                                  return (
                                    <div
                                      key={item.to}
                                      className={`transition-[opacity,transform] duration-300 ease-in-out ${
                                        open
                                          ? "translate-y-0 opacity-100"
                                          : "translate-y-1 opacity-0"
                                      }`}
                                      style={open ? { transitionDelay: `${i * 25}ms` } : undefined}
                                    >
                                      <SideLink
                                        to={item.to}
                                        icon={item.icon}
                                        label={t(item.labelKey)}
                                        collapsed={sidebarCollapsed}
                                        labelDelay={delay}
                                        unexplored={isUnexplored(item.to)}
                                        unexploredLabel={t("nav.unexplored")}
                                      />
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    });
                  })()}
                </nav>
              )}
            </div>
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 border-b border-paper-300 bg-paper-50/85 backdrop-blur dark:border-umber-700 dark:bg-umber-900/85">
            <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3 sm:px-6 lg:px-8 xl:max-w-screen-2xl xl:px-10">
              {/* The wordmark now lives at the top of the sidebar rail
                  (above) so its dark coloring reaches the page's true
                  top-left corner. The workspace chip is what's left on this
                  side. */}
              <div className="flex items-center gap-3">{user && <WorkspaceSwitcher />}</div>
              {/* Header icon row — every button is a 44×44 square so tap targets
                  line up with the avatar pill and stay HIG-compliant on mobile.
                  gap-1 is plenty between square buttons; gap-2 made the row
                  spread out beyond the wordmark on narrow viewports. */}
              <div className="flex items-center gap-1">
                {/* Feedback now lives in the ProfileMenu dropdown for everyone
                 *  (passed down via `onOpenFeedback` below). Compass, language
                 *  and the bell each fall back into the dropdown on their own
                 *  terms instead — see `showCompass`/`showLanguage`/`showBell`
                 *  above and the matching `onOpenTour`/`languageInHeader`/
                 *  `onOpenNotifications` props passed to ProfileMenu below. */}
                {user && !inAdminView && showCompass && (
                  <button
                    type="button"
                    className="hidden h-11 w-11 items-center justify-center rounded-full text-ink-700 transition-colors hover:bg-paper-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-ink-700 focus-visible:ring-offset-2 sm:inline-flex dark:text-paper-200 dark:hover:bg-umber-800 dark:focus-visible:ring-paper-100"
                    onClick={() => {
                      markCompassUsed();
                      setTourOpen(true);
                    }}
                    aria-label={t("tour.aria_label")}
                    title={t("tour.aria_label")}
                  >
                    <Compass size={18} aria-hidden="true" />
                  </button>
                )}
                {showLanguage && (
                  <LocaleSwitcher
                    className="hidden sm:block"
                    buttonClassName="inline-flex h-11 w-11 items-center justify-center rounded-full text-ink-700 transition-colors hover:bg-paper-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-ink-700 focus-visible:ring-offset-2 dark:text-paper-200 dark:hover:bg-umber-800 dark:focus-visible:ring-paper-100"
                  />
                )}
                {/* Always mounted while signed in so the unread poll keeps
                 *  running — `headerVisible` only swaps whether its own
                 *  trigger renders here vs. the profile menu owning it. */}
                {user && (
                  <NotificationBell
                    headerVisible={showBell}
                    open={notifOpen}
                    onOpenChange={setNotifOpen}
                    onUnreadChange={setNotifUnread}
                  />
                )}
                <button
                  type="button"
                  className="hidden h-11 w-11 items-center justify-center rounded-full text-ink-700 transition-colors hover:bg-paper-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-ink-700 focus-visible:ring-offset-2 min-[360px]:inline-flex dark:text-paper-200 dark:hover:bg-umber-800 dark:focus-visible:ring-paper-100"
                  onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
                  aria-label={theme === "dark" ? t("nav.switch_to_light") : t("nav.switch_to_dark")}
                  title={theme === "dark" ? t("nav.switch_to_light") : t("nav.switch_to_dark")}
                >
                  {theme === "dark" ? (
                    <Sun size={18} aria-hidden="true" />
                  ) : (
                    <Moon size={18} aria-hidden="true" />
                  )}
                </button>
                <ProfileMenu
                  theme={theme}
                  onToggleTheme={() => setTheme(theme === "dark" ? "light" : "dark")}
                  onOpenFeedback={() => setFeedbackOpen(true)}
                  onOpenShare={() => {
                    setShareSource("profile_dropdown");
                    setShareOpen(true);
                  }}
                  onOpenNotifications={user && !showBell ? () => setNotifOpen(true) : undefined}
                  notificationsUnread={notifUnread ?? undefined}
                  onOpenTour={
                    user && !inAdminView && !showCompass
                      ? () => {
                          markCompassUsed();
                          setTourOpen(true);
                        }
                      : undefined
                  }
                  languageInHeader={showLanguage}
                />
              </div>
            </div>
          </header>

          <div className="mx-auto flex w-full max-w-7xl gap-4 px-4 pb-28 pt-6 sm:px-6 sm:pb-8 lg:px-8 xl:max-w-screen-2xl xl:px-10">
            <main
              id="main-content"
              ref={mainRef}
              tabIndex={-1}
              data-admin-shell={inAdminView ? "true" : undefined}
              /* Couple workspace marker — scopes the warm espresso text palette
                 override in index.css (ink/navy → umber) so it never touches the
                 admin shell, auth, or public pages. */
              data-app-shell={inAdminView ? undefined : "true"}
              className="flex-1 min-w-0 focus:outline-none"
            >
              {children}
            </main>
          </div>
        </div>
      </div>

      {/* Phone bottom nav — 4 tabKey-flagged items + "More" button that
          opens a bottom sheet with the rest. Admin view uses the same 4+More
          pattern with a short-label tab set (suppliers, feedback, users,
          analytics) and a violet tint to mirror the desktop rail.
          `md:hidden` (was `lg:hidden`) — tablet now gets the icon-only rail
          above instead of duplicating with a bottom nav. */}
      <nav
        data-coach-target="bottom-nav"
        /* `safe-edges` adds left/right insets too, so the nav doesn't run
         * under the Dynamic Island on iPhone landscape. `will-change` +
         * `translate-z` keeps iOS Safari from re-compositing the bar every
         * time the address bar slides; without it the icons jitter during
         * scroll on the iOS 17+ minimal UI. */
        style={{ transform: "translateZ(0)", willChange: "transform" }}
        className="safe-edges fixed bottom-0 left-0 right-0 z-20 border-t backdrop-blur md:hidden border-paper-300 bg-paper-50/95 dark:border-umber-700 dark:bg-umber-900/95"
      >
        <div className="mx-auto grid max-w-md grid-cols-5 px-2 py-2">
          {displayItems
            .filter((item) => item.tabKey)
            .slice(0, 4)
            .map((item) => {
              const badgeKey = inAdminView ? (item as AdminNavItem).badgeKey : undefined;
              const badgeCount = badgeKey && adminBadges ? adminBadges[badgeKey] : 0;
              return (
                <BottomLink
                  key={item.to}
                  to={item.to}
                  icon={item.icon}
                  variant={inAdminView ? "admin" : "default"}
                  badgeCount={badgeCount}
                  unexplored={isUnexplored(item.to)}
                >
                  {t(item.tabKey ?? item.labelKey)}
                </BottomLink>
              );
            })}
          <button
            type="button"
            data-coach-target="more-button"
            onClick={() => setMoreOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={moreOpen}
            className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-lg px-1 py-1 text-[11px] ${
              moreOpen ? "text-ink-900 dark:text-paper-50" : "text-ink-500 dark:text-umber-200"
            }`}
          >
            <span className="relative inline-flex">
              <MoreHorizontal size={18} aria-hidden="true" />
              {moreHasUnexplored && (
                <span
                  aria-hidden="true"
                  className="absolute -right-1.5 -top-1 h-1.5 w-1.5 rounded-full bg-umber-400 dark:bg-umber-300"
                />
              )}
            </span>
            <span className="truncate">{t("nav.tab_more")}</span>
          </button>
        </div>
      </nav>

      {moreOpen && (
        <MoreSheet
          items={
            inAdminView
              ? (displayItems.filter((item) => !item.tabKey) as NavItem[])
              : coupleItems.filter((item) => !item.tabKey)
          }
          title={t("nav.more_sheet_title")}
          closeLabel={t("a11y.close")}
          onClose={() => setMoreOpen(false)}
          translate={t}
          isUnexplored={isUnexplored}
          unexploredLabel={t("nav.unexplored")}
        />
      )}

      <FeedbackDialog
        open={feedbackOpen}
        onClose={() => setFeedbackOpen(false)}
        source="app"
        context={location.pathname}
      />
      <KeyboardShortcutsSheet open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      {/* Trigger counters ride along only for the automatic open — on a
       *  dropdown open they'd describe nothing about why the user is here. */}
      <ShareWeddlyDialog
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        source={shareSource}
        {...(shareSource === "automatic_popup" && shareActivity
          ? {
              sessionNumber: shareActivity.sessions,
              meaningfulActions: shareActivity.actions,
            }
          : {})}
      />
      {/* First-run coach-marks. Mounts only on mobile and only when the
       *  user hasn't seen them — the component self-gates on localStorage
       *  + viewport. Admin view skips so admins don't see couple-facing
       *  onboarding when they hop in to moderate. */}
      {/* The coach tour walks the planner rail; a camera-only shell has none. */}
      {!inAdminView && !cameraOnly && <CoachMarks />}
      <FeatureTour open={tourOpen} onClose={() => setTourOpen(false)} />
    </div>
  );
}

/** Section divider that sits between sidebar groups — also the toggle that
 *  expands / collapses the group's rows. Renders a label flanked by two thin
 *  hairlines (with a chevron) when the rail is expanded, and a single
 *  centered hairline (no text) when it's collapsed — so the visual break is
 *  preserved without overflowing the narrow rail. In the icon-only rail the
 *  hairline is still a button, so a section the couple collapsed stays
 *  re-openable at any width.
 *
 *  `collapsed` reflects the user's laptop-level preference; at md (tablet)
 *  the rail is forced icon-only regardless, so the labelled header is
 *  hidden via `lg:flex` and a hairline is shown via `md:block lg:hidden`.
 *  `isOpen` / `onToggle` drive the per-section collapse (see
 *  `sectionCollapsed` in AppShell). */
function SidebarGroupHeader({
  label,
  collapsed,
  isOpen,
  onToggle,
}: {
  label: string;
  collapsed?: boolean;
  isOpen?: boolean;
  onToggle?: () => void;
}) {
  // Fixed-height (h-6) row in every state — labelled when the laptop rail is
  // expanded, a centred hairline at tablet / when collapsed. Because a section
  // break takes the same vertical space either way, every icon below it lands
  // on the exact same row when the user toggles the rail.
  return (
    // `mt-1` sets a small, deliberate gap before each category so sections
    // read as distinct, while the items inside a category sit flush (the
    // parent nav uses `gap-0`). The fixed `h-6` keeps an icon landing on the
    // same row whether the rail is expanded or collapsed, and the tightened
    // rhythm lets all 15 links + 4 headers fit one desktop screen unscrolled.
    <button
      type="button"
      onClick={onToggle}
      disabled={!onToggle}
      aria-expanded={isOpen}
      aria-label={label}
      title={label}
      className={`group/hdr relative mt-1 flex h-6 w-full items-center px-2 ${
        onToggle ? "cursor-pointer rounded-lg transition-colors" : "cursor-default"
      }`}
    >
      {/* Labelled header — fully-expanded laptop rail only. Absolutely
          overlaid on the hairline so the two crossfade (opacity) as the rail
          toggles, in sync with the width tween, instead of swapping instantly. */}
      <div
        className={`pointer-events-none absolute inset-x-2 hidden items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-umber-300 transition-opacity duration-300 ease-in-out lg:flex ${
          collapsed ? "opacity-0" : "opacity-100"
        }`}
      >
        <span
          className="h-px flex-1 bg-umber-700 transition-colors group-hover/hdr:bg-umber-500"
          aria-hidden
        />
        <span className="whitespace-nowrap">{label}</span>
        {onToggle && (
          <span
            aria-hidden="true"
            className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center text-ink-400 transition-[color,transform] duration-200 group-hover/hdr:text-blush-600 ${
              isOpen ? "" : "-rotate-90"
            }`}
          >
            <ChevronDown size={11} strokeWidth={2.5} />
          </span>
        )}
        <span
          className="h-px flex-1 bg-umber-700 transition-colors group-hover/hdr:bg-umber-500"
          aria-hidden
        />
      </div>
      {/* Hairline — tablet (icon-only) always, and laptop when collapsed;
          fades out at lg+ when the labelled header takes over. A toggleable
          section keeps its chevron in the middle of the line, so a bare
          hairline in the icon rail still reads as something that opens. */}
      <div
        className={`flex w-full items-center gap-1 transition-opacity duration-300 ease-in-out ${
          collapsed ? "" : "lg:opacity-0"
        }`}
        aria-hidden
      >
        <span className="h-px flex-1 bg-umber-700 transition-colors group-hover/hdr:bg-umber-500" />
        {onToggle && (
          <>
            <span
              className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center text-umber-300 transition-[color,transform] duration-200 group-hover/hdr:text-blush-600 ${
                isOpen ? "" : "-rotate-90"
              }`}
            >
              <ChevronDown size={11} strokeWidth={2.5} />
            </span>
            <span className="h-px flex-1 bg-umber-700 transition-colors group-hover/hdr:bg-umber-500" />
          </>
        )}
      </div>
    </button>
  );
}

/** `.eyebrow`-styled subhead between admin nav groups. Only renders in the
 *  fully-expanded laptop rail; tablet (icon-only) + collapsed laptop get a
 *  quiet hairline divider instead so the grouping survives without labels.
 *  `isFirst` suppresses the top hairline+margin so the first group's header
 *  sits flush with the "Admin" eyebrow above it. */
function AdminSidebarGroupHeader({
  label,
  collapsed,
  isFirst,
}: {
  label: string;
  collapsed?: boolean;
  isFirst?: boolean;
}) {
  // Fixed-height (h-7) row in every state so it occupies the same vertical
  // space whether labelled (expanded) or a hairline (collapsed/tablet) — keeps
  // admin nav icons on the same row across a collapse toggle, matching the
  // couple SidebarGroupHeader.
  return (
    <div className="flex h-7 items-center px-2">
      {/* `.eyebrow` subhead — fully-expanded rail only. The rail is
          permanently dark, so `.eyebrow`'s own light-mode color
          (`text-ink-500`) is overridden here to the tone it already used
          under `dark:` — a plain utility class wins over the `@apply`'d
          one regardless of the app's own light/dark toggle. */}
      {!collapsed && (
        <div className="eyebrow hidden w-full text-umber-300 lg:block" aria-hidden>
          {label}
        </div>
      )}
      {/* Hairline — icon-only modes. Skipped above the first group so the
          "Admin" eyebrow already provides the visual break. */}
      {!isFirst && (
        <div
          className={`h-px w-full bg-neutral-800/40 ${collapsed ? "" : "lg:hidden"}`}
          aria-hidden
        />
      )}
    </div>
  );
}

/** Couple-side sidebar link. The `collapsed` prop drives laptop+ behaviour;
 *  at md (tablet) the rail is forced icon-only via responsive utilities so
 *  iPad portrait still gets a usable sidebar. */
function SideLink({
  to,
  icon,
  label,
  collapsed,
  labelDelay,
  unexplored,
  unexploredLabel,
}: {
  to: string;
  icon: ReactNode;
  label: string;
  collapsed?: boolean;
  /** ms this row's label waits before animating on rail expand — the stagger
   *  that walks labels in top-to-bottom. A collapse always retracts at 0ms so
   *  the whole rail recedes together. */
  labelDelay?: number;
  /** The couple has never opened this destination. Renders the row muted,
   *  which is the whole nudge: the rail reads as a map of what is still
   *  unexplored, and a single visit clears it. Deliberately NOT a disabled
   *  look — hover restores full ink, so it never reads as locked. */
  unexplored?: boolean;
  /** Translated "not opened yet", appended to the accessible name so the
   *  muted state isn't a sighted-only signal. */
  unexploredLabel?: string;
}) {
  // Where the hover label should sit, in viewport coordinates, or null when the
  // row isn't hovered. It has to be a PORTAL, not an absolutely-positioned span
  // inside the row: the rail's scroll box is `overflow-y-auto`, and CSS turns
  // the other axis into `auto` as well, so a label parked at `left-full` was
  // clipped a few pixels past the icon — the collapsed rail showed a black stub
  // where a word should be. Nothing inside that box can escape it.
  const [tip, setTip] = useState<{ top: number; left: number } | null>(null);
  // Anything that moves the icon out from under the label (the rail scrolling
  // inside itself on a short viewport, a resize) hides it rather than leaving it
  // floating beside the wrong row. Capture phase, because the scroll happens on
  // an inner box and never bubbles to window.
  useEffect(() => {
    if (!tip) return;
    const clear = () => setTip(null);
    window.addEventListener("scroll", clear, true);
    window.addEventListener("resize", clear);
    return () => {
      window.removeEventListener("scroll", clear, true);
      window.removeEventListener("resize", clear);
    };
  }, [tip]);
  // Base classes describe the icon-only shape used at md (tablet) and at
  // lg+ when `collapsed` is true. The expanded variant keeps the same fixed
  // `h-9` height and just grows its width to fit the label — so every row is
  // the same height collapsed or expanded, and an icon stays on the exact
  // same row when the user toggles the rail (paired with the fixed-height
  // SidebarGroupHeader below, which does the same for section breaks).
  // Width (applied in the className below, not here): every expanded row
  // stretches to fill the rail (`lg:w-auto`), so a hover highlight covers the
  // exact same box as the active "Áttekintés" pill instead of hugging its
  // content — the couple asked for a uniform full-width target on hover (this
  // also matches AdminSideLink, which was already `lg:w-auto` on every row).
  // `lg:mx-2` insets the pill box by the same 8px the section dividers use
  // (`inset-x-2`), so the dark header, every hover row, and the group hairlines
  // share one left edge.
  // `mx-auto` centers the fixed w-9 icon square inside the wider rail track
  // (md tablet, and lg when collapsed) — without it the row hugs the rail's
  // left edge instead of sitting under the centered collapse toggle above.
  // `lg:mx-2` overrides it back to a fixed inset once the rail is expanded.
  const shape = collapsed
    ? "h-8 w-9 mx-auto justify-center"
    : "h-8 w-9 mx-auto justify-center lg:mx-2 lg:justify-start lg:px-3";
  return (
    <NavLink
      to={to}
      end={to === "/app"}
      aria-label={unexplored && unexploredLabel ? `${label} — ${unexploredLabel}` : label}
      onMouseEnter={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        setTip({ top: r.top + r.height / 2, left: r.right + 10 });
      }}
      onMouseLeave={() => setTip(null)}
      className={({ isActive }) => {
        // `stationery-coffee-rail` (index.css) is `stationery-coffee`'s
        // permanently-dark-rail cousin: `stationery-coffee` itself renders
        // near-black `umber-900` in light mode, which would vanish into the
        // rail's own `umber-900/950` background now that the rail no longer
        // follows the app's light/dark toggle — the raised `umber-600` tone
        // it otherwise only got under `dark:` is what has to show always.
        // Every row shares this one active color — the guest group (wishlist,
        // guest page, games) used to break off into a colder `stationery-dark`
        // pill (blush in `dark:`) to read as "set apart"; the rail reads more
        // like one system now that every section answers "you are here" the
        // same way.
        const active = "stationery-coffee-rail text-paper-50";
        // Collapsed rows stay the fixed `w-9` icon square (base shape); at lg+
        // every row fills the rail so hover + active share one box size.
        const width = collapsed ? "" : "lg:w-auto";
        // Unvisited rows sit one tone back (label AND icon, both currentColor)
        // and come forward on hover, so the muting reads as "not been here"
        // rather than "not available".
        const idle = unexplored
          ? "text-paper-200/50 hover:bg-umber-800 hover:text-paper-200"
          : "text-paper-200 hover:bg-umber-800";
        // `relative` still anchors the unexplored dot; the hover label is
        // portalled and no longer needs a hover group here.
        return `relative flex items-center rounded-xl text-sm transition-colors ${shape} ${width} ${
          isActive ? active : idle
        }`;
      }}
    >
      {icon}
      {/* Label stays mounted at lg so a collapse toggle fades + slides it
          out (opacity + max-width + margin) in sync with the rail's width
          tween, instead of popping in/out. Hidden outright at md (the rail is
          icon-only there). The `overflow-hidden` clips the text as it shrinks;
          `whitespace-nowrap` keeps it on one line while it collapses. */}
      <span
        style={{ transitionDelay: `${collapsed ? 0 : (labelDelay ?? 0)}ms` }}
        className={`hidden overflow-hidden whitespace-nowrap transition-[max-width,opacity,margin] duration-300 ease-in-out lg:inline-block ${
          collapsed ? "lg:max-w-0 lg:opacity-0" : "lg:ml-3 lg:max-w-[10rem] lg:opacity-100"
        }`}
      >
        {label}
      </span>
      {/* Hover label for the icon-only rail, mounted on <body> so no ancestor's
          overflow can clip it. The lg-expanded rail shows the real label, so the
          media query still hides this one there — same rule as before, it just
          lives on a fixed-position node now. */}
      {tip !== null &&
        createPortal(
          <span
            // Purely visual: the row's aria-label already carries the name, so
            // announcing it again from <body> would just double it up.
            aria-hidden="true"
            style={{ top: tip.top, left: tip.left }}
            className={`pointer-events-none fixed z-50 -translate-y-1/2 whitespace-nowrap rounded-md bg-ink-900 px-2 py-1 text-xs font-medium text-white shadow-md dark:bg-umber-950${
              !collapsed ? " lg:hidden" : ""
            }`}
          >
            {label}
          </span>,
          document.body,
        )}
    </NavLink>
  );
}

/** Sidebar link for admin pages. Inactive rows read as the regular
 *  neutral nav (ink-700) so the rail doesn't shout across every
 *  item; the active row alone fills a deep koromfekete pill that signals
 *  "you are here".
 *
 *  Like `SideLink`, the `collapsed` prop drives laptop+ behaviour while md
 *  is always icon-only — tablet rail had been hidden entirely before this,
 *  making analytics unreachable on iPad portrait. */
function AdminSideLink({
  to,
  icon,
  label,
  collapsed,
  badgeCount,
}: {
  to: string;
  icon: ReactNode;
  label: string;
  collapsed?: boolean;
  /** Unread-style count rendered as a small red index on the right of the
   *  row. Hidden when zero. Capped at 99 to keep the pill from blowing up.
   *  In collapsed mode it shrinks to a 8px dot anchored to the icon. */
  badgeCount?: number;
}) {
  const shape = collapsed
    ? "h-8 w-9 mx-auto justify-center"
    : "h-8 w-9 mx-auto justify-center lg:mx-2 lg:w-auto lg:justify-start lg:gap-3 lg:px-3";
  return (
    <NavLink
      to={to}
      // Always announced — labels are hidden at md and at lg+ collapsed,
      // so SR users + tooltip hover both rely on title/aria-label here.
      title={label}
      aria-label={label}
      className={({ isActive }) =>
        `flex items-center rounded-xl text-sm transition-colors ${shape} ${
          isActive ? "bg-neutral-700 text-white" : "text-paper-200 hover:bg-umber-800"
        }`
      }
    >
      {/* Icon-only badge: an 8px dot anchored to the icon. Always rendered
          at md (tablet); at lg+ it's swapped out for the labelled pill via
          `lg:hidden`. */}
      <span className={`relative inline-flex ${collapsed ? "" : "lg:hidden"}`}>
        {icon}
        {badgeCount && badgeCount > 0 ? (
          <span
            aria-label={`${badgeCount} new`}
            className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-blush-600"
          />
        ) : null}
      </span>
      {/* Labelled row — only at lg+ expanded. */}
      {!collapsed && (
        <>
          <span className="hidden lg:inline-flex">{icon}</span>
          <span className="hidden flex-1 lg:inline">{label}</span>
          {badgeCount && badgeCount > 0 ? (
            <span className="hidden lg:inline-flex">
              <SidebarBadge count={badgeCount} />
            </span>
          ) : null}
        </>
      )}
    </NavLink>
  );
}

/** Small red unread-style index. Rendered on admin nav rows (desktop +
 *  mobile) when the matching aggregate count is > 0. Capped at 99+ so
 *  the pill doesn't grow unbounded. */
function SidebarBadge({ count }: { count: number }) {
  const display = count > 99 ? "99+" : String(count);
  return (
    <span
      aria-label={`${count} new`}
      className="inline-flex min-w-[18px] items-center justify-center rounded-full bg-blush-600 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white"
    >
      {display}
    </span>
  );
}

/** Bottom-sheet rendering the nav items that didn't fit in the 4-tab mobile
 *  bar. Portal-mounted so it floats above the bottom nav with its own
 *  backdrop; closes on ESC, backdrop tap, and route change (handled by the
 *  caller's `location.pathname` effect). */
function MoreSheet({
  items,
  title,
  closeLabel,
  onClose,
  translate,
  isUnexplored,
  unexploredLabel,
}: {
  items: NavItem[];
  title: string;
  closeLabel: string;
  onClose: () => void;
  translate: (key: string) => string;
  /** Same predicate the rail uses — a tile the couple has never opened keeps
   *  the muted label + dot here too, since on a phone the sheet IS the rail. */
  isUnexplored?: (to: string) => boolean;
  unexploredLabel?: string;
}) {
  useEffect(() => {
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = "";
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  return createPortal(
    <div
      className="fixed inset-0 z-30 flex items-end justify-center bg-ink-900/40 backdrop-blur-sm md:hidden"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        /* `overscroll-contain` stops the page underneath from scrolling
         * when the user momentum-scrolls inside the sheet — iOS Safari
         * otherwise treats the body-overflow lock as a soft hint. */
        className="safe-edges w-full overflow-y-auto overscroll-contain rounded-t-2xl border-t border-paper-300 bg-paper-50 px-4 pb-3 pt-4 shadow-pop dark:border-umber-700 dark:bg-umber-900 dark:text-paper-100"
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-base font-semibold">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={closeLabel}
            className="inline-flex h-11 w-11 items-center justify-center rounded-full text-ink-700 hover:bg-paper-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-ink-700 focus-visible:ring-offset-2 dark:text-paper-200 dark:hover:bg-umber-800 dark:focus-visible:ring-paper-100"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <ul className="grid grid-cols-3 gap-2">
          {items.map((item) => {
            const fresh = isUnexplored?.(item.to) === true;
            const label = translate(item.labelKey);
            return (
              <li key={item.to}>
                <NavLink
                  to={item.to}
                  aria-label={
                    fresh && unexploredLabel ? `${label} — ${unexploredLabel}` : undefined
                  }
                  className={({ isActive }) =>
                    `relative flex aspect-square flex-col items-center justify-center gap-1.5 rounded-xl border px-2 text-center text-xs ${
                      isActive
                        ? "border-ink-900 bg-ink-900/5 text-ink-900 dark:border-paper-100 dark:bg-paper-100/10 dark:text-paper-50"
                        : fresh
                          ? "border-paper-300 text-ink-400 hover:bg-paper-200 dark:border-umber-700 dark:text-paper-200/50 dark:hover:bg-umber-800"
                          : "border-paper-300 text-ink-700 hover:bg-paper-200 dark:border-umber-700 dark:text-paper-200 dark:hover:bg-umber-800"
                    }`
                  }
                >
                  {fresh && (
                    <span
                      aria-hidden="true"
                      className="absolute right-2 top-2 h-1.5 w-1.5 rounded-full bg-umber-400 dark:bg-umber-300"
                    />
                  )}
                  {item.icon}
                  <span className="truncate">{label}</span>
                </NavLink>
              </li>
            );
          })}
        </ul>
      </div>
    </div>,
    document.body,
  );
}

function BottomLink({
  to,
  icon,
  children,
  variant = "default",
  badgeCount,
  unexplored,
}: {
  to: string;
  icon: ReactNode;
  children: ReactNode;
  variant?: "default" | "admin";
  /** Same red index as the desktop AdminSideLink. Anchors top-right of
   *  the icon so it sits above the label like a notification dot. */
  badgeCount?: number;
  /** Never-opened destination — the small brass dot from the sidebar, so the
   *  phone bar tells the same story as the rail. */
  unexplored?: boolean;
}) {
  // Light mode: admin variant is koromfekete neutral, default stays navy. Dark mode flips to
  // a cream / blush palette so the labels actually read against the
  // umber-900 nav bar — the prior `text-ink-500` (deep navy) was
  // effectively invisible on dark, per the "dark dashboard nem látszik
  // jól" report.
  const active =
    variant === "admin"
      ? "text-neutral-950 dark:text-neutral-200"
      : "text-ink-900 dark:text-paper-50";
  const idle =
    variant === "admin" ? "text-ink-500 dark:text-umber-200" : "text-ink-500 dark:text-umber-200";
  return (
    <NavLink
      to={to}
      end={to === "/app"}
      className={({ isActive }) =>
        `flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-lg px-1 py-1 text-[11px] ${
          isActive ? active : idle
        }`
      }
    >
      <span className="relative inline-flex">
        {icon}
        {badgeCount && badgeCount > 0 ? (
          <span
            aria-label={`${badgeCount} new`}
            className="absolute -right-2 -top-2 inline-flex min-w-[16px] items-center justify-center rounded-full bg-blush-600 px-1 py-0.5 text-[9px] font-semibold leading-none text-white"
          >
            {badgeCount > 9 ? "9+" : badgeCount}
          </span>
        ) : null}
        {unexplored && !badgeCount ? (
          <span
            aria-hidden="true"
            className="absolute -right-1.5 -top-1 h-1.5 w-1.5 rounded-full bg-umber-400 dark:bg-umber-300"
          />
        ) : null}
      </span>
      <span className="truncate">{children}</span>
    </NavLink>
  );
}

/** Route-layout wrapper. Mount this at the parent `/app` route so the
 *  AppShell — sidebar, header, workspace switcher — stays mounted across
 *  every couple-facing navigation. Without this, each /app/* route renders
 *  its own AppShell instance, which causes the sidebar to flash and the
 *  WorkspaceSwitcher to refetch on every page change. Child pages just
 *  return their content (no AppShell wrapper). */
export function AppShellLayout() {
  return (
    <AppShell>
      <CollaborationActivityProvider>
        <Outlet />
      </CollaborationActivityProvider>
    </AppShell>
  );
}
