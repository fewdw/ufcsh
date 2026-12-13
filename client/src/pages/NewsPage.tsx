import { useMemo, useState } from "react";
import type { NewsPage as NewsData } from "../api";
import { PANEL } from "../components/chartTokens";
import { PAGE } from "../research";
import { useSeo } from "../seo";
import { storeLocal } from "../preferences";
import NewsRow from "../components/NewsRow";
import { OFF_KEY, savedOff, savedSummaries, SUMMARIES_KEY } from "../newsPreferences";
import { fetchPage, useInfiniteList } from "../useInfiniteList";
import { LoadMore } from "../components/InfiniteList";
import OptionsSheet, { SwitchRow } from "../components/OptionsSheet";
import RequestNotice from "../components/RequestNotice";
import { FilterSearch, PageState } from "../components/ResearchKit";

const LEGEND = "px-2.5 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider text-zinc-500";

function Settings({ sources, off, setOff, summaries, setSummaries }: {
  sources: NewsData["sources"]; off: ReadonlySet<string>; setOff: (off: string[]) => void; summaries: boolean; setSummaries: (on: boolean) => void;
}) {
  const on = sources.filter((source) => !off.has(source.name)).length;
  const toggle = (name: string, value: boolean) => setOff(value ? [...off].filter((source) => source !== name) : [...off, name]);
  return (
    <OptionsSheet label="Settings" count={on < sources.length ? `${on}/${sources.length}` : null} onReset={() => { setOff([]); setSummaries(true); }}>
      <div className="max-h-[60vh] overflow-y-auto px-1.5 pb-1.5">
        <SwitchRow label="Summaries" hint="A few lines on what each story says, by AI" on={summaries} onChange={setSummaries} />
        <p className={LEGEND}>Sources</p>
        <p className="px-2.5 pb-1 text-[11px] text-zinc-400">A story another outlet you keep on also ran stays, credited to that outlet.</p>
        {sources.map((source) => (
          <SwitchRow key={source.name} label={source.name} hint={source.ok ? undefined : "Couldn’t be read lately"} on={!off.has(source.name)} onChange={(value) => toggle(source.name, value)} />
        ))}
      </div>
    </OptionsSheet>
  );
}

export default function NewsPage() {
  const [offList, setOffList] = useState<string[]>(savedOff);
  const [summaries, setSummariesState] = useState(savedSummaries);
  const [query, setQuery] = useState("");
  useSeo({ title: "UFC News", description: "The latest UFC news from every major outlet in one list, newest first, every headline linked to its source.", path: "/news" });
  const off = useMemo(() => new Set(offList), [offList]);
  const setOff = (next: string[]) => {
    setOffList(next);
    storeLocal(OFF_KEY, JSON.stringify(next));
  };
  const setSummaries = (on: boolean) => {
    setSummariesState(on);
    storeLocal(SUMMARIES_KEY, on ? "1" : "0");
  };
  const search = useMemo(() => {
    const params = new URLSearchParams();
    if (offList.length) params.set("off", [...offList].sort().join(","));
    if (query.trim()) params.set("q", query.trim());
    return params.toString();
  }, [offList, query]);
  const list = useInfiniteList({
    resetKey: search,
    load: (offset) => {
      const params = [search, offset ? `offset=${offset}` : ""].filter(Boolean).join("&");
      return fetchPage<NewsData>(params ? `/api/news?${params}` : "/api/news", {}, "The news could not be loaded.");
    },
    items: (page) => page.latest,
    itemKey: (story) => story.url,
  });

  const first = list.first;
  if (!first) {
    return list.error
      ? <div className="p-4"><RequestNotice onRetry={() => void list.retry()}>Couldn’t load the news.</RequestNotice></div>
      : <PageState>Loading the news…</PageState>;
  }
  const stories = list.items;
  return (
    <div className={PAGE}>
      <div className="mx-auto w-full max-w-5xl px-2 pb-16 pt-3 sm:px-6 sm:pt-5 lg:px-8">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <h1 className="section-title mr-auto max-sm:w-full">UFC news</h1>
          <div className="min-w-0 flex-1 sm:max-w-80"><FilterSearch value={query} onChange={setQuery} placeholder="Search the news" /></div>
          <Settings sources={first.sources} off={off} setOff={setOff} summaries={summaries} setSummaries={setSummaries} />
        </div>

        <section className={`${PANEL} px-4 sm:px-6`} aria-label={query.trim() ? "Search results" : "News"}>
          {query.trim() ? <h2 className="py-2 text-[12px] font-bold uppercase tracking-[0.12em] text-zinc-900">{first.total} {first.total === 1 ? "story" : "stories"} for “{query.trim()}”</h2> : null}
          {!stories.length ? <p className="py-10 text-center text-sm text-zinc-500">{query.trim() ? "Nothing matches." : "Nothing from the outlets you keep on."}</p> : null}
          {stories.map((story) => <NewsRow key={story.url} story={story} summaries={summaries} />)}
          <LoadMore list={list} />
        </section>
      </div>
    </div>
  );
}
