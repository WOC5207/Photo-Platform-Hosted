"use client";

import { useEffect, useRef, useState, type ComponentProps } from "react";
import { Link, usePathname } from "@/i18n/navigation";
import LanguageSwitcher from "@/components/LanguageSwitcher";
import SiteModeSwitch from "@/components/SiteModeSwitch";
import ThemeToggle from "@/components/ThemeToggle";
import ContactUsButton, { type ContactUsLabels } from "@/components/ContactUsButton";
import { usePresence } from "@/hooks/usePresence";

/** The current gallery or booking section stays marked on its child pages. */
export function PublicSectionLink({ href, className, ...props }: ComponentProps<typeof Link> & { href: string }) {
  const path = usePathname();
  const active = path === href || path.startsWith(href + "/")
    || (href.endsWith("/booking") && /^\/(book|my-booking|draw)\//.test(path));
  return (
    <Link
      {...props}
      href={href}
      aria-current={active ? (path === href ? "page" : "location") : undefined}
      className={`${className ?? ""} ${active ? "bg-accent-surface text-fg! underline decoration-accent decoration-2 underline-offset-4" : ""}`}
    />
  );
}

export interface MobileNavLabels {
  directory: string;
  gallery: string;
  booking: string;
  account: string;
  menu: string;
  toggleTheme: string;
  contact: string;
}

export default function MobileNav({
  basePath,
  accountHref,
  labels,
  showBooking = true,
  showContact = false,
  contact
}: {
  /** Root of the owner's site, e.g. "/u/alice" — locale is added by Link. */
  basePath: string;
  /** Login for visitors; the signed-in photographer's dashboard otherwise. */
  accountHref: "/login" | "/dashboard";
  labels: MobileNavLabels;
  showBooking?: boolean;
  showContact?: boolean;
  contact?: { title: string; url: string; qrUrl: string; labels: ContactUsLabels };
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  // The menu rises in and sinks out as the site's dialogs do.
  const { present, leaving } = usePresence(open);

  useEffect(() => {
    if (!open) return;
    function onClickAway(e: MouseEvent) {
      if ((e.target as Element)?.closest?.(".dialog-overlay")) return;
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape" && !document.querySelector('[role="dialog"]')) {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener("click", onClickAway);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onClickAway);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const linkClass =
    "flex min-h-11 items-center rounded-lg px-3 py-2 text-fg-muted transition hover:bg-accent-surface hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40";

  return (
    <div ref={rootRef} data-leaving={leaving || undefined} onBlur={(event) => {
      if (event.relatedTarget?.closest?.('[role="dialog"]')) return;
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }} className="relative shrink-0 xl:hidden">
      <button
        ref={triggerRef}
        type="button"
        aria-label={labels.menu}
        aria-expanded={open}
        aria-controls={present ? "public-mobile-navigation" : undefined}
        onClick={() => setOpen((v) => !v)}
        className="flex h-11 w-11 items-center justify-center rounded-lg border border-border-strong text-fg-muted transition hover:border-fg-faint hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          className="h-5 w-5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        >
          <path strokeLinecap="round" d="M4 6h16M4 12h16M4 18h16" />
        </svg>
      </button>
      {present && (
        <nav
          id="public-mobile-navigation"
          aria-label={labels.menu}
          inert={leaving}
          className="dialog-panel absolute right-0 top-full z-50 mt-2 flex max-h-[calc(100dvh-5.5rem-env(safe-area-inset-bottom))] w-[min(17rem,calc(100vw-2rem))] flex-col gap-1 overflow-y-auto overscroll-contain rounded-xl border border-border bg-raised p-2 text-sm shadow-xl"
        >
          <Link href="/" onClick={() => setOpen(false)} className={linkClass}>
            {labels.directory}
          </Link>
          <PublicSectionLink href={`${basePath}/gallery`} onClick={() => setOpen(false)} className={linkClass}>
            {labels.gallery}
          </PublicSectionLink>
          {showBooking && (
            <PublicSectionLink href={`${basePath}/booking`} onClick={() => setOpen(false)} className={linkClass}>
              {labels.booking}
            </PublicSectionLink>
          )}
          {showContact && contact && (
            <ContactUsButton
              title={contact.title}
              url={contact.url}
              qrUrl={contact.qrUrl}
              labels={contact.labels}
              className={`${linkClass} text-left`}
            />
          )}
          <Link href={accountHref} onClick={() => setOpen(false)} className={linkClass}>
            {labels.account}
          </Link>
          <div className="mt-1 border-t border-fg/10 pt-1">
            <SiteModeSwitch current="classic" className="w-full justify-between px-3" />
          </div>
          <div className="mt-1 flex items-center justify-between border-t border-fg/10 px-3 pt-2">
            <LanguageSwitcher />
            <ThemeToggle label={labels.toggleTheme} />
          </div>
        </nav>
      )}
    </div>
  );
}
