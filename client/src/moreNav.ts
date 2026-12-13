export type Section = { href: string; label: string; paths: string[] };
type Group = { label: string; sections: Section[] };

/** The pages behind More, in one column. */
export const GROUPS: Group[] = [
  { label: "More", sections: [
    { href: "/stats", label: "Stats", paths: ["/stats"] },
    { href: "/news", label: "News", paths: ["/news"] },
    { href: "/roster", label: "Roster", paths: ["/roster"] },
    { href: "/officials", label: "Officials", paths: ["/officials", "/judges", "/referees"] },
    { href: "/venues", label: "Venues", paths: ["/venues"] },
    { href: "/locations", label: "Locations", paths: ["/locations"] },
    { href: "/awards", label: "Awards", paths: ["/awards"] },
    { href: "/controversial", label: "Controversial", paths: ["/controversial"] },
    { href: "/info", label: "About UFC.sh", paths: ["/info"] },
  ] },
];

const within = (pathname: string, path: string) => pathname === path || pathname.startsWith(`${path}/`);
export const current = (pathname: string, section: Section) => section.paths.some((path) => within(pathname, path));
const groupOf = (pathname: string) => GROUPS.find((group) => group.sections.some((section) => current(pathname, section)));

export const inMore = (pathname: string) => groupOf(pathname) !== undefined;
