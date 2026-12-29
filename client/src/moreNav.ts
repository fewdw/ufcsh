export type Section = { href: string; label: string; paths: string[] };
type Group = { label: string; sections: Section[] };

/** The pages behind More, in one column. */
export const GROUPS: Group[] = [
  { label: "More", sections: [
    { href: "/stats", label: "Stats", paths: ["/stats"] },
    { href: "/news", label: "News", paths: ["/news"] },
    // Roster, Officials, Venues, Locations, Awards and Controversial, tabbed by `BrowseTabs`.
    { href: "/roster", label: "Browse", paths: ["/roster", "/officials", "/judges", "/referees", "/venues", "/locations", "/awards", "/controversial"] },
    { href: "/api", label: "API & MCP", paths: ["/api"] },
  ] },
];

const within = (pathname: string, path: string) => pathname === path || pathname.startsWith(`${path}/`);
export const current = (pathname: string, section: Section) => section.paths.some((path) => within(pathname, path));
const groupOf = (pathname: string) => GROUPS.find((group) => group.sections.some((section) => current(pathname, section)));

/** Where the More button leads when it is pressed rather than opened. */
export const MORE_HOME = GROUPS[0].sections[0].href;

export const inMore = (pathname: string) => groupOf(pathname) !== undefined;
