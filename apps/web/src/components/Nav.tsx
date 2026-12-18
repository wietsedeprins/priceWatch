"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS: Array<[href: string, label: string]> = [
  ["/", "Overzicht"],
  ["/producten", "Producten"],
  ["/alerts", "Alerts"],
  ["/meldingen", "Meldingen"],
  ["/zoekbronnen", "Zoekbronnen"],
  ["/instellingen", "Instellingen"],
  ["/systeem", "Systeem"],
];

export function Nav() {
  const pathname = usePathname();
  const active = (href: string) => (href === "/" ? pathname === "/" : pathname.startsWith(href));
  return (
    <nav aria-label="Hoofdmenu" className="nav">
      {LINKS.map(([href, label]) => (
        <Link key={href} href={href} aria-current={active(href) ? "page" : undefined}>
          {label}
        </Link>
      ))}
    </nav>
  );
}

export function LogoutButton() {
  async function logout() {
    await fetch("/api/session", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
    });
    window.location.assign("/login");
  }
  return (
    <button type="button" className="link-button" onClick={logout}>
      Afmelden
    </button>
  );
}
