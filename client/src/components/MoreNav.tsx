import { current, GROUPS, type Section } from "../moreNav";
import { Fragment, type ReactNode } from "react";
import { useLocation } from "react-router-dom";

type Item = (section: Section, active: boolean) => ReactNode;

/** Every More group, in order, as `group` and `item` draw them. */
export function MoreGroups({ group, item }: { group: (label: string, links: ReactNode) => ReactNode; item: Item }) {
  const { pathname } = useLocation();
  return <>
    {GROUPS.map((each) => <Fragment key={each.label}>{group(each.label, each.sections.map((section) => item(section, current(pathname, section))))}</Fragment>)}
  </>;
}
