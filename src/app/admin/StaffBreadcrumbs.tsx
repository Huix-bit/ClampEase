"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";

export type Crumb = { label: string; href?: string };

const LIST_QUERY_PREFIX = "ce:list-query:";

/** Search, filter and page of a list page, remembered for this browser tab. */
function storedQuery(pathname: string) {
  try { return sessionStorage.getItem(LIST_QUERY_PREFIX + pathname) || ""; } catch { return ""; }
}

/** "/admin/clamps#vehicles" + "?q=x" -> "/admin/clamps?q=x#vehicles". Links that already carry a query are kept. */
function withQuery(href: string, query: string) {
  if (!query || href.includes("?")) return href;
  const [path, hash] = href.split("#");
  return `${path}${query}${hash ? `#${hash}` : ""}`;
}

/**
 * Breadcrumb trail for staff pages. On a list page (rememberList) it stores the
 * current query string; on a detail page the parent list link restores it, so
 * returning keeps the officer's search, filters and page.
 */
export default function StaffBreadcrumbs({ crumbs, rememberList = false }: { crumbs: Crumb[]; rememberList?: boolean }) {
  const [hrefs, setHrefs] = useState(() => crumbs.map((crumb) => crumb.href));

  useEffect(() => {
    if (rememberList) {
      try { sessionStorage.setItem(LIST_QUERY_PREFIX + window.location.pathname, window.location.search); } catch { /* ignore */ }
    }
    setHrefs(crumbs.map((crumb) => crumb.href && withQuery(crumb.href, storedQuery(crumb.href.split(/[?#]/)[0]))));
  }, [crumbs, rememberList]);

  return (
    <nav className="staff-breadcrumbs" aria-label="Breadcrumb">
      <ol>
        {crumbs.map((crumb, index) => {
          const last = index === crumbs.length - 1;
          const href = hrefs[index];
          return (
            <li key={`${crumb.label}-${index}`}>
              {href && !last ? <Link href={href}>{crumb.label}</Link> : <span aria-current={last ? "page" : undefined}>{crumb.label}</span>}
              {!last && <ChevronRight size={14} aria-hidden="true" />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
