import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CalendarDays, Check, Copy, X } from "lucide-react";
import { oneOf, readPreference, writePreference } from "../preferences";
import { CLOSE_BUTTON, CLOSE_ICON, DIALOG_TITLE } from "../ui";
import { accountsEnabled } from "../auth";
import { segmentedIdle, segmentedSelected } from "./segmented";
import { AppleLogo, GoogleLogo, OutlookLogo } from "./calendarLogos";
import { GoogleCalendarConnect } from "./GoogleCalendarConnect";
import { CALENDAR_TILE, knownZone, resumeGoogleCalendar, type FeedCards as Cards, type FeedStart, type Returning } from "../googleCalendar";

/** The server builds the subscription feed. The reader chooses the cards,
 *  start section and time zone here and can connect a Google calendar. */
const parseFeedStart = oneOf<FeedStart>("early", "main");
const parseCards = oneOf<Cards>("all", "ppv", "fight_night");

/** The reader's own zone, as the browser knows it. */
const localZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** Every zone the browser knows, the reader's own and the chosen one among
 *  them even when the list leaves out that alias ("Asia/Calcutta"), as
 *  "America/New York". */
function zoneOptions(own: string, chosen: string): { value: string; label: string }[] {
  let zones: string[] = [];
  try { zones = Intl.supportedValuesOf("timeZone"); } catch { /* older browsers: the reader's own only */ }
  for (const zone of new Set([chosen, own])) if (!zones.includes(zone)) zones = [zone, ...zones];
  return zones.map((zone) => ({ value: zone, label: zone.replace(/_/g, " ") }));
}

/** The feed's address, defaults left out (the server's `calendarQuery`). */
function feedPath(cards: Cards, from: FeedStart, tz: string): string {
  const params = new URLSearchParams();
  if (cards !== "all") params.set("cards", cards);
  if (from !== "early") params.set("from", from);
  params.set("tz", tz);
  return `/cal/ufc.ics?${params}`;
}

function Segmented<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void;
}) {
  return <div>
    <div className="flex items-stretch gap-1 rounded-2xl bg-zinc-100 p-1" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option.value} type="button" aria-pressed={value === option.value} onClick={() => onChange(option.value)}
          className={`flex min-h-9 min-w-0 flex-1 flex-col sm:flex-auto items-center justify-center whitespace-nowrap rounded-xl px-1.5 py-1.5 text-center text-[13px] font-medium leading-tight transition sm:text-xs ${
            value === option.value ? segmentedSelected : segmentedIdle}`}>
          <span>{option.label}</span>
        </button>
      ))}
    </div>
  </div>;
}

/** The zone each bout's estimated walkout time is written in. */
function ZonePicker({ value, own, onChange }: { value: string; own: string; onChange: (zone: string) => void }) {
  const zones = useMemo(() => zoneOptions(own, value), [own, value]);
  return <label className="block">
    <span className="mb-1.5 block text-xs font-medium text-zinc-700">Estimated walkout times in</span>
    <select value={value} onChange={(change) => onChange(change.target.value)}
      className="h-9 w-full truncate rounded-lg border border-zinc-200 bg-zinc-50 pl-3 pr-8 text-sm text-zinc-900 outline-none focus:border-zinc-400 sm:text-xs">
      {zones.map((option) => <option key={option.value} value={option.value}>{option.label}{option.value === own ? " (your location)" : ""}</option>)}
    </select>
  </label>;
}

/** One calendar app: its mark and its name. */
function Action({ href, logo, title, newTab }: {
  href: string; logo: ReactNode; title: string; newTab?: boolean;
}) {
  return <a href={href} target={newTab ? "_blank" : undefined} rel={newTab ? "noopener noreferrer" : undefined} className={CALENDAR_TILE}>
    {logo}<span className="truncate">{title}</span>
  </a>;
}

/** Google, Apple and Outlook in a row. */
function Actions({ google, apple, outlook }: { google: ReactNode; apple: ReactNode; outlook: ReactNode }) {
  return <div className="grid grid-cols-3 gap-2">{google}{apple}{outlook}</div>;
}

type Resume = { cards: Cards; from: FeedStart; tz: string | null; stage: Returning };

function SubscribePanel({ resume }: { resume?: Resume }) {
  const [cards, setCards] = useState<Cards>(() => resume?.cards ?? readPreference<Cards>("calendar:cards", "all", parseCards));
  const [from, setFrom] = useState<FeedStart>(() => resume?.from ?? readPreference<FeedStart>("calendar:from", "early", parseFeedStart));
  // Walkout times are written in the reader's own zone unless they pick
  // another (or their Google calendar already uses another); not remembered.
  const [own] = useState(localZone);
  const [tz, setTz] = useState(() => resume?.tz ?? own);
  // A late Google response must not replace choices made while it was loading,
  // or the explicit choices carried back from signing in or granting access.
  const edited = useRef(false);
  const restoreGoogleOptions = useCallback((savedCards: Cards, savedFrom: FeedStart, savedTz: string | null) => {
    if (resume || edited.current) return;
    setCards(savedCards);
    setFrom(savedFrom);
    const zone = knownZone(savedTz);
    if (zone) setTz(zone);
  }, [resume]);
  const [copied, setCopied] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { writePreference("calendar:cards", cards, "all"); }, [cards]);
  useEffect(() => { writePreference("calendar:from", from, "early"); }, [from]);
  useEffect(() => { setCopied(false); }, [cards, from, tz]);

  const path = feedPath(cards, from, tz);
  const https = `${window.location.origin}${path}`;
  const webcal = `webcal://${window.location.host}${path}`;
  const copy = async () => {
    try { await navigator.clipboard.writeText(https); }
    catch { input.current?.select(); return; }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };
  const apps = (google: ReactNode) => <Actions google={google}
    apple={<Action href={webcal} logo={<AppleLogo />} title="Apple" />}
    outlook={<Action href={`https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(https)}&name=UFC`} newTab logo={<OutlookLogo />} title="Outlook" />} />;
  return <div className="space-y-4 px-5 py-4">
    <div className="grid gap-4 sm:grid-cols-[3fr_2fr] sm:gap-3">
      <Segmented label="Cards" value={cards} onChange={(value) => { edited.current = true; setCards(value); }} options={[
        { value: "all", label: "All" }, { value: "ppv", label: "PPV" }, { value: "fight_night", label: "Fight Nights" },
      ]} />
      <Segmented label="Include" value={from} onChange={(value) => { edited.current = true; setFrom(value); }} options={[
        { value: "early", label: "Full card" }, { value: "main", label: "Main card" },
      ]} />
    </div>
    <ZonePicker value={tz} own={own} onChange={(value) => { edited.current = true; setTz(value); }} />
    {accountsEnabled
      ? <GoogleCalendarConnect cards={cards} from={from} tz={tz} returning={resume?.stage ?? null} onOptionsLoaded={restoreGoogleOptions}>
        {(google, below) => <div>{apps(google)}{below}</div>}
      </GoogleCalendarConnect>
      : apps(<Action href={`https://calendar.google.com/calendar/render?cid=${encodeURIComponent(webcal)}`} newTab logo={<GoogleLogo />} title="Google" />)}
    <div>
      <div className="mb-1.5 text-xs font-medium text-zinc-700">Or copy the link into any calendar app</div>
      <div className="flex items-center gap-2">
        <input ref={input} readOnly value={https} aria-label="Calendar link" onFocus={(event) => event.currentTarget.select()}
          className="h-9 min-w-0 flex-1 rounded-lg border border-zinc-200 bg-zinc-50 px-3 font-mono text-xs text-zinc-700 outline-none focus:border-zinc-400" />
        <button type="button" onClick={() => void copy()}
          className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 transition hover:border-zinc-300 hover:bg-zinc-50">
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
    {accountsEnabled ? null : <p className="text-[11px] leading-4 text-zinc-500">
      New cards, bouts and start times arrive on your calendar app's own schedule: about hourly on Apple and Outlook, every few hours on Google. On Android, subscribe with Google Calendar in a browser and it syncs to the app.
    </p>}
  </div>;
}

function CalendarDialog({ open, onClose, resume }: { open: boolean; onClose: () => void; resume?: Resume }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open && !node.open) node.showModal();
    else if (!open && node.open) node.close();
  }, [open]);
  const close = () => {
    dialog.current?.close();
    onClose();
  };
  return <dialog ref={dialog} onCancel={(e) => { e.preventDefault(); close(); }}
    onClick={(e) => { if (e.target === e.currentTarget) close(); }}
    aria-labelledby="calendar-dialog-title"
    className="search-dialog fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[min(28rem,calc(100%-1.5rem))] max-w-none overflow-y-auto overscroll-contain rounded-2xl border border-zinc-200 bg-white p-0 text-zinc-900 shadow-2xl">
    {open ? <>
      <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-zinc-100 bg-white px-5 py-3.5">
        <div className="min-w-0 flex-1">
          <h2 id="calendar-dialog-title" className={DIALOG_TITLE}>Add UFC to Calendar</h2>
          <p className="mt-0.5 truncate text-xs text-zinc-500">
            Every card in a calendar of its own, kept up to date
          </p>
        </div>
        <button type="button" onClick={close} aria-label="Close" className={`-mr-2 ${CLOSE_BUTTON}`}>
          <X className={CLOSE_ICON} aria-hidden="true" />
        </button>
      </div>
      <SubscribePanel resume={resume} />
    </> : null}
  </dialog>;
}

/** Open the calendar subscription from the profile. */
export function SubscribeCalendarButton({ className = "", children }: { className?: string; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" onClick={() => setOpen(true)} aria-label={children ? undefined : "Subscribe to the UFC calendar"}
      title="Subscribe to the UFC calendar" className={className}>
      {children ?? <CalendarDays className={CLOSE_ICON} aria-hidden="true" />}
    </button>
    <CalendarDialog open={open} onClose={() => setOpen(false)} />
  </>;
}

/** Back from Google, or from signing in on the way there: the subscription
 *  opens again to finish connecting. */
export function GoogleCalendarReturn() {
  const [resume, setResume] = useState<Resume | null>(null);
  useEffect(() => {
    const found = resumeGoogleCalendar();
    if (found) setResume(found);
  }, []);
  return resume ? <CalendarDialog open onClose={() => setResume(null)} resume={resume} /> : null;
}
