"use client";

import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { ChevronDown, Menu, X } from "lucide-react";
import BrandLogo from "@/app/BrandLogo";

export type NavItem = { key: string; label: string; href: string };
export type NavEntry = { key: string; label: string; href?: string; children?: NavItem[] };

const COLLAPSED_KEY = "ce:nav:collapsed";

/**
 * Persistent staff sidebar. Groups expand and collapse (remembered for the browser
 * session); the group holding the current page always starts open. On small
 * screens the whole menu folds behind a Menu button. Presentation only: every
 * page still checks the signed-in role itself.
 */
export default function StaffSidebar({ entries, active, roleLabel }: { entries: NavEntry[]; active: string; roleLabel: string }) {
  const menuId = useId();
  const [menuOpen, setMenuOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<string[]>([]);

  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(COLLAPSED_KEY) || "[]");
      if (!Array.isArray(saved)) return;
      // The group holding the current page always starts open.
      const activeGroups = entries.filter((entry) => entry.children?.some((item) => item.key === active)).map((entry) => entry.key);
      setCollapsed(saved.filter((key): key is string => typeof key === "string" && !activeGroups.includes(key)));
    } catch { /* storage unavailable: all groups open */ }
  }, [entries, active]);

  function toggleGroup(key: string) {
    setCollapsed((current) => {
      const next = current.includes(key) ? current.filter((item) => item !== key) : [...current, key];
      try { sessionStorage.setItem(COLLAPSED_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }

  const link = (item: NavItem, nested = false) => (
    <li key={item.key}>
      <Link
        className={nested ? "staff-nav-link staff-nav-sublink" : "staff-nav-link"}
        href={item.href}
        aria-current={item.key === active ? "page" : undefined}
        onClick={() => setMenuOpen(false)}
      >
        {item.label}
      </Link>
    </li>
  );

  return (
    <aside className="staff-sidebar" data-menu-open={menuOpen ? "true" : "false"}>
      <button
        type="button"
        className="staff-menu-button"
        aria-expanded={menuOpen}
        aria-controls={menuId}
        onClick={() => setMenuOpen((open) => !open)}
      >
        {menuOpen ? <X size={16} aria-hidden="true" /> : <Menu size={16} aria-hidden="true" />}
        <span>Menu</span>
      </button>
      <nav id={menuId} className="staff-nav" aria-label={`${roleLabel} navigation`}>
        <p className="staff-nav-role"><BrandLogo variant="emblem" /><span>{roleLabel} portal</span></p>
        <ul>
          {entries.map((entry) => {
            if (!entry.children) return entry.href ? link({ key: entry.key, label: entry.label, href: entry.href }) : null;
            const holdsActive = entry.children.some((item) => item.key === active);
            const open = !collapsed.includes(entry.key);
            const groupId = `${menuId}-${entry.key}`;
            return (
              <li key={entry.key} className="staff-nav-group" data-active={holdsActive ? "true" : undefined}>
                <button
                  type="button"
                  className="staff-nav-group-toggle"
                  aria-expanded={open}
                  aria-controls={groupId}
                  onClick={() => toggleGroup(entry.key)}
                >
                  <span>{entry.label}</span>
                  <ChevronDown size={15} aria-hidden="true" />
                </button>
                <ul id={groupId} hidden={!open}>
                  {entry.children.map((item) => link(item, true))}
                </ul>
              </li>
            );
          })}
        </ul>
      </nav>
    </aside>
  );
}
