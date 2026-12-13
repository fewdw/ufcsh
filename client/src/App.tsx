import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Link, Navigate, Route, Routes, useLocation, useNavigationType } from "react-router-dom";
import AccountButton from "./components/AccountButton";
import CmdK from "./components/CmdK";
import SearchGlyph from "./components/SearchGlyph";
import LiveMatchup from "./components/LiveMatchup";
import useMediaQuery from "./useMediaQuery";
import { ChevronDown, Moon, Shield, Sun } from "lucide-react";
import { accountsEnabled, useAccount } from "./auth";
import { rememberAdmin, useAdminResource, wasAdmin, type AdminSession } from "./admin";
import { inMore } from "./moreNav";
import { MoreGroups } from "./components/MoreNav";
import { pageViewTracker, sendPageView, watchPageTiming } from "./pageViews";
import { useSettings, withRanking } from "./settings";
import { prefetch } from "./api";
import { useLinkPrefetch, warmSections } from "./useLinkPrefetch";
import { page } from "./loadPage";
import { pages } from "./pages";
import RouteErrorBoundary from "./components/RouteErrorBoundary";
import ParlaySlip from "./components/ParlaySlip";
import { ShortcutProvider } from "./shortcuts";
import { DevStatsOverlay, isDevSite } from "./devStats";
import { LivePreviewPanel } from "./livePreview";

/** Only a reader coming back from Google (or from signing in on the way)
 *  loads the calendar dialog here, to finish connecting their calendar. */
const ReportIssueDialog = lazy(() => import("./components/ReportIssueDialog"));
const GoogleCalendarReturn = lazy(() => import("./components/CalendarDialog").then(module => ({ default: module.GoogleCalendarReturn })));
const returningToCalendar = accountsEnabled && /[?&]calendar=(google|signin)\./.test(window.location.search);

const EventsPage = page(pages.events, module => module.default);
const OverlayPage = page(pages.overlay, module => module.default);
const FighterPage = page(pages.fighter, module => module.default);
const RankingsPage = page(pages.rankings, module => module.default);
const StatsPage = page(pages.stats, module => module.default);
const AdminPage = page(pages.admin, module => module.default);
const ProfilePage = page(pages.profile, module => module.default);
const AuthPage = page(pages.auth, module => module.default);
const JudgePage = page(pages.judge, module => module.default);
const RefereePage = page(pages.referee, module => module.default);
const VenuePage = page(pages.venue, module => module.default);
const OfficialsPage = page(pages.directories, module => module.OfficialsPage);
const VenuesPage = page(pages.directories, module => module.VenuesPage);
const LocationsPage = page(pages.directories, module => module.LocationsPage);
const AwardsPage = page(pages.directories, module => module.AwardsPage);
const ControversialPage = page(pages.controversial, module => module.default);
const LocationPage = page(pages.venue, module => module.LocationPage);
const InfoPage = page(pages.info, module => module.default);
const RosterPage = page(pages.roster, module => module.default);
const NewsPage = page(pages.news, module => module.default);

const NAV_ITEM = "site-link font-display";
const WIDE_NAV = "(min-width: 64rem)";

/** Admin, just before More, as a shield: listed only for the few who have it. */
function AdminLink({ active }: { active: boolean }) {
  const { isLoaded, user } = useAccount();
  const { data } = useAdminResource<AdminSession>(isLoaded && user ? "/api/admin/session" : null);
  if (data) rememberAdmin(data.admin);
  else if (isLoaded && !user) rememberAdmin(false);
  if (!wasAdmin()) return null;
  const load = () => { void pages.admin().catch(() => {}); };
  return (
    <Link to="/admin" aria-label="Admin" title="Admin" aria-current={active ? "page" : undefined} onPointerEnter={load} onFocus={load} onTouchStart={load}
      className={NAV_ITEM}>
      <Shield className="h-3.5 w-3.5 sm:h-4 sm:w-4" aria-hidden="true" />
    </Link>
  );
}

/** A mouse opens the directory on hover. Touch and keyboard toggle it. */
function MoreMenu({ pathname, active, open, setOpen, onReport }: { pathname: string; active: boolean; open: boolean; setOpen: (open: boolean) => void; onReport?: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const expanded = useMediaQuery(WIDE_NAV);
  useEffect(() => setOpen(false), [pathname, setOpen]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, [open, setOpen]);
  const wide = () => window.matchMedia("(min-width: 768px)").matches;
  return <div ref={ref} className="relative flex"
    onPointerEnter={(e) => { if (e.pointerType === "mouse" && wide()) setOpen(true); }}
    onPointerLeave={(e) => { if (e.pointerType === "mouse") setOpen(false); }}>
    <button type="button" onClick={e => setOpen((wide() && (e.nativeEvent as PointerEvent).pointerType === "mouse") || !open)}
      aria-expanded={open}
      aria-current={active ? "page" : undefined}
      className={NAV_ITEM}>
      More
      <ChevronDown className={`hidden h-3.5 w-3.5 transition-transform md:block ${open ? "rotate-180" : ""}`} aria-hidden="true" />
    </button>
    {/* A thin triangle beside the button catches a pointer cutting across
        to a far link; the top padding bridges the gap below it. */}
    {open ? <div aria-hidden="true" className="absolute left-full top-0 hidden h-full w-56 [clip-path:polygon(0_0,100%_100%,0_100%)] md:block" /> : null}
    {open ? <div className="absolute right-0 top-full z-50 pt-1.5 md:left-0 md:right-auto">
      <div className="max-h-[calc(100dvh-5rem)] w-max min-w-44 overflow-y-auto rounded-xl border border-zinc-200 bg-white p-2 shadow-lg">
        <MoreGroups group={(label, links) => (
          <ul key={label} aria-label={label} className="flex flex-col gap-0.5">{links}</ul>
        )} item={(section, current) => expanded && (section.href === "/stats" || section.href === "/news") ? null : (
          <li key={section.href}>
            <Link to={section.href} aria-current={current ? "page" : undefined}
              className={`block whitespace-nowrap rounded-lg px-2 py-2 text-[13px] transition-colors min-[375px]:px-3 min-[375px]:text-sm ${current ? "bg-zinc-100 font-medium text-zinc-900" : "text-zinc-500 hover:bg-zinc-50 hover:text-zinc-900"}`}>
              {section.label}
            </Link>
          </li>
        )} />
        {onReport ? <div className="mt-1 border-t border-zinc-100 pt-1">
          <button type="button" onClick={() => { setOpen(false); onReport(); }}
            className="block w-full whitespace-nowrap rounded-lg px-2 py-2 text-left text-[13px] text-zinc-500 transition-colors hover:bg-zinc-50 hover:text-zinc-900 min-[375px]:px-3 min-[375px]:text-sm">
            Report an issue
          </button>
        </div> : null}
      </div>
    </div> : null}
  </div>;
}

function Header({ onSearch }: { onSearch: () => void }) {
  const { pathname } = useLocation();
  const { settings, update } = useSettings();
  const dark = settings.theme === "dark";
  const [moreOpen, setMoreOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  // The bout on now sits mid-row only while it fits whole; the moment its
  // names would be cut, it drops to its own line instead.
  const slotRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLDivElement>(null);
  const [pillFits, setPillFits] = useState(true);
  useEffect(() => {
    const slot = slotRef.current;
    const pill = pillRef.current;
    if (!slot || !pill) return;
    const measure = () => setPillFits(pill.offsetWidth <= slot.clientWidth);
    const observer = new ResizeObserver(measure);
    observer.observe(slot);
    observer.observe(pill);
    return () => observer.disconnect();
  }, []);
  const isRankings = pathname.startsWith("/rankings");
  const expanded = useMediaQuery(WIDE_NAV);
  const isMore = inMore(pathname) && !(expanded && ["/stats", "/news"].includes(pathname));
  const isAdmin = pathname === "/admin" || pathname.startsWith("/admin/");
  // Profiles belong to no section of the nav, so none of them is lit.
  const isProfile = pathname.startsWith("/profiles");
  const links = [
    // Pointing at a section starts its code and its first data, so a tap
    // lands on it loaded.
    { href: "/", label: "Events", active: !isRankings && !isProfile && !inMore(pathname) && !isAdmin, load: () => { warmSections(settings.rankingSource); return pages.events(); } },
    { href: "/rankings", label: "Rankings", active: isRankings, load: () => { prefetch(withRanking("/api/rankings", settings.rankingSource)); return pages.rankings(); } },
    ...(expanded ? [
      { href: "/stats", label: "Stats", active: pathname === "/stats", load: pages.stats },
      { href: "/news", label: "News", active: pathname === "/news", load: pages.news },
    ] : []),
  ];

  return (
    <header className="site-header relative shrink-0">
      {/* One row, everything in normal flow: the logo and the nav on the left,
          the actions on the right, and the bout on now taking whatever is
          between them. Nothing is positioned over anything else, so no width
          can make two of them collide. */}
      <div className="site-bar mx-auto flex max-w-[112rem] items-center">
        <Link to="/" aria-label="UFC.sh home" title={isDevSite ? "Development preview" : undefined} className="site-brand font-display">
          UFC<span>.sh</span>
        </Link>
        <nav className="flex self-stretch" aria-label="Main">
          {links.map((link) => (
            <Link
              key={link.href}
              to={link.href}
              onPointerEnter={() => { void link.load().catch(() => {}); }}
              onFocus={() => { void link.load().catch(() => {}); }}
              onTouchStart={() => { void link.load().catch(() => {}); }}
              aria-current={link.active ? "page" : undefined}
              className={NAV_ITEM}
            >
              {link.label}
            </Link>
          ))}
          {accountsEnabled ? <AdminLink active={isAdmin && !moreOpen} /> : null}
          <MoreMenu pathname={pathname} active={isMore} open={moreOpen} setOpen={setMoreOpen}
            onReport={accountsEnabled ? () => setReportOpen(true) : undefined} />
        </nav>

        {/* The middle of the row from `md` up, and its own line below that —
            never dropped or cut short, since it is the one thing on the page
            that changes minute to minute. */}
        <div ref={slotRef} className="hidden min-w-0 flex-1 justify-center overflow-hidden md:flex">
          <div ref={pillRef} className={`w-max shrink-0 ${pillFits ? "" : "invisible"}`}><LiveMatchup /></div>
        </div>

        <div className="ml-auto flex shrink-0 items-center sm:gap-2 md:ml-0">
          <button
            type="button"
            onClick={onSearch}
            aria-label="Search fighters, events and fights"
            className="site-action flex items-center justify-center gap-2 sm:w-auto sm:px-3"
          >
            <SearchGlyph className="size-4" />
            <span className="hidden text-[13px] sm:inline">Search anything</span>
            <kbd className="ml-3 hidden rounded border border-white/20 px-1.5 py-0.5 text-[10px] font-medium lg:inline">⌘ K</kbd>
          </button>
          <button
            type="button"
            onClick={() => update("theme", dark ? "light" : "dark")}
            aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}
            aria-pressed={dark}
            title={dark ? "Light mode" : "Dark mode"}
            className="site-action grid place-items-center"
          >
            {dark ? <Sun className="h-4 w-4" aria-hidden="true" /> : <Moon className="h-4 w-4" aria-hidden="true" />}
          </button>
          {accountsEnabled ? <AccountButton /> : null}
        </div>
      </div>

      {/* `empty:hidden` keeps this strip off the page entirely on the days
          there is no card running, which is most of them. */}
      <div className={`flex justify-center border-t border-white/10 px-2 py-0.5 empty:hidden ${pillFits ? "md:hidden" : ""}`}>
        <LiveMatchup />
      </div>
      {accountsEnabled && reportOpen ? (
        <RouteErrorBoundary>
          <Suspense fallback={null}><ReportIssueDialog open onClose={() => setReportOpen(false)} /></Suspense>
        </RouteErrorBoundary>
      ) : null}
    </header>
  );
}

/** The events list, an event's card and a fight opened on top of it are one
 *  continuous view — opening or closing a fight, or switching between fights
 *  on the same card, must not reset it. Everything else still remounts (and
 *  clears a stuck error) on its own pathname. */
function routeGroup(pathname: string): string {
  return pathname === "/" || pathname.startsWith("/events/") || pathname.startsWith("/fights/") ? "events" : pathname;
}

export default function App() {
  const location = useLocation();
  const navigationType = useNavigationType();
  const isPageView = useRef(pageViewTracker());
  const [searchOpen, setSearchOpen] = useState(false);
  const { settings } = useSettings();
  useLinkPrefetch(settings.rankingSource);

  useEffect(() => watchPageTiming(wasAdmin), []);

  useEffect(() => {
    // React changes pages without a new document request. Count those views by
    // route on the server; it discards usernames and fight IDs immediately.
    const path = location.pathname;
    if (isPageView.current(path, { replace: navigationType === "REPLACE", state: location.state })) sendPageView(path, wasAdmin());
    // Only a change of page is a view: how the reader got there is read as it was then.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname]);

  // Colour transitions come back once the first page has been drawn (see the
  // theme script in index.html).
  useEffect(() => {
    const frame = requestAnimationFrame(() => document.documentElement.classList.remove("no-transitions"));
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const previous = window.history.scrollRestoration;
    window.history.scrollRestoration = "manual";
    const handler = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
        setSearchOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", handler);
    return () => {
      window.history.scrollRestoration = previous;
      window.removeEventListener("keydown", handler);
    };
  }, []);

  const openSearch = useCallback(() => setSearchOpen(true), []);
  // A stream overlay is the card alone: no header, no page behind it.
  if (location.pathname === "/overlay" || location.pathname.startsWith("/overlay/")) return (
    <Suspense fallback={null}>
      <Routes>
        <Route path="/overlay" element={<OverlayPage />} />
        <Route path="/overlay/:fightId" element={<OverlayPage />} />
      </Routes>
    </Suspense>
  );
  return (
    <ShortcutProvider onSearch={openSearch}>
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-zinc-100 text-zinc-900">
      <Header onSearch={openSearch} />
      {isDevSite ? <DevStatsOverlay /> : null}
      {isDevSite ? <LivePreviewPanel /> : null}
      {returningToCalendar ? <Suspense fallback={null}><GoogleCalendarReturn /></Suspense> : null}
      <div className="min-h-0 flex-1 overflow-hidden">
        {/* One boundary for the whole app, outside the per-section error
            boundary: navigations run as transitions, so a page whose code is
            still on its way leaves the current one on screen until it is
            ready instead of flashing a fallback. */}
        <Suspense fallback={<div role="status" className="appear-late flex h-full items-center justify-center text-sm text-zinc-400">Loading…</div>}>
        <RouteErrorBoundary key={routeGroup(location.pathname)}>
        <Routes>
          <Route path="/" element={<EventsPage />} />
          <Route path="/events/:eventId" element={<EventsPage />} />
          <Route path="/fights/:fightId" element={<EventsPage />} />
          <Route path="/fighters/:fighterId" element={<FighterPage />} />
          <Route path="/rankings" element={<RankingsPage />} />
          <Route path="/stats" element={<StatsPage />} />
          <Route path="/officials" element={<OfficialsPage />} />
          <Route path="/venues" element={<VenuesPage />} />
          <Route path="/locations" element={<LocationsPage />} />
          <Route path="/awards" element={<AwardsPage />} />
          <Route path="/controversial" element={<ControversialPage />} />
          <Route path="/roster" element={<RosterPage />} />
          <Route path="/judges/:slug" element={<JudgePage />} />
          <Route path="/referees/:slug" element={<RefereePage />} />
          <Route path="/venues/:slug" element={<VenuePage />} />
          <Route path="/locations/:slug" element={<LocationPage />} />
          <Route path="/news" element={<NewsPage />} />
          <Route path="/admin" element={<AdminPage />} />
          <Route path="/admin/bugs" element={<AdminPage />} />
          <Route path="/profiles/:handle" element={<ProfilePage />} />
          {/* Both moved into the profile. */}
          <Route path="/leaderboards" element={<Navigate to="/profiles/me?tab=leaderboards" replace />} />
          <Route path="/report" element={<Navigate to="/profiles/me" replace />} />
          <Route path="/info" element={<InfoPage />} />
          <Route path="/sign-in/*" element={<AuthPage mode="sign-in" />} />
          <Route path="/sign-up/*" element={<AuthPage mode="sign-up" />} />
          <Route path="*" element={<div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-zinc-500"><h1>This page couldn’t be found.</h1><Link to="/" className="font-semibold text-zinc-900 underline">Back to events</Link></div>} />
        </Routes>
        </RouteErrorBoundary>
        </Suspense>
      </div>
      <CmdK open={searchOpen} onClose={() => setSearchOpen(false)} />
      <ParlaySlip />
    </div>
    </ShortcutProvider>
  );
}
