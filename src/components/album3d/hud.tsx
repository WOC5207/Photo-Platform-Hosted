"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Screen } from "@/lib/siteMode";
import { EditTextButton } from "./editText";
import styles from "./ArchiveSite.module.css";

/** HUD pieces shared by the 3D site's screens. */

export const pad = (n: number, width = 2) => String(n).padStart(width, "0");
export const wrap = (value: number, count: number) => ((value % count) + count) % count;
/** Screens drawn as a menu over the scene. */
export const MENU_SCREENS: Screen["kind"][] = ["title", "settings", "login", "photographers", "photographer"];

/**
 * A value that rolls when it changes: the old one leaves upward as the new
 * one arrives. The first
 * value shows as is. `layer` styles both the old and the new text.
 */
export function Roll({ value, className = "", layer = "" }: { value: string; className?: string; layer?: string }) {
  const [state, setState] = useState({ now: value, was: "", turn: 0 });
  const shown = state.now === value ? state : { now: value, was: state.now, turn: state.turn + 1 };
  if (shown !== state) setState(shown);
  return (
    <span className={`${styles.roll} ${className}`}>
      {shown.turn > 0 && (
        <span key={`was-${shown.turn}`} aria-hidden="true" className={`${styles.rollOut} ${layer}`}>
          {shown.was}
        </span>
      )}
      <span key={`now-${shown.turn}`} className={`${shown.turn > 0 ? styles.rollIn : ""} ${layer}`}>
        {shown.now}
      </span>
    </span>
  );
}

/** Digits that roll when they change, as the reference's counters do. */
export function Rolling({ value }: { value: string }) {
  return (
    <span aria-hidden="true" className="tabular-nums">
      {value.split("").map((ch, i) =>
        /\d/.test(ch) ? <Roll key={i} value={ch} className={styles.digit} /> : <span key={i}>{ch}</span>
      )}
    </span>
  );
}

export interface MenuItem {
  key: string;
  label: string;
  sub?: string;
  /** Optional group label shown above this item. */
  section?: string;
  /** Styles the label as a destructive action. */
  danger?: boolean;
  /** A setting's current value, changed with ← → or Enter. */
  value?: string;
  /** Leaves the 3D site, so it shows an outward arrow. */
  external?: boolean;
  /** The message keys behind the label and subtitle, which editing mode lets platform admins reword. */
  text?: string[];
  run: () => void;
}

function placeRail(ol: HTMLOListElement) {
  const button = ol.querySelector<HTMLElement>("[data-menu-item][aria-current]");
  const item = button?.parentElement;
  if (item && button) {
    ol.style.setProperty("--marker-x", `${item.offsetLeft}px`);
    ol.style.setProperty("--marker-y", `${item.offsetTop + button.offsetTop + button.offsetHeight / 2 - 18}px`);
  }
  return button;
}

/**
 * A game-style menu: one focused item at a time, moved with the arrow keys
 * (handled by the screen) or the pointer, confirmed with Enter or a click.
 */
export function GameMenu({
  label,
  items,
  focus,
  onFocus,
  className = ""
}: {
  label: string;
  items: MenuItem[];
  focus: number;
  onFocus: (index: number) => void;
  className?: string;
}) {
  // A single rail tracks the active row, even in two-column landscape menus.
  const list = useRef<HTMLOListElement>(null);
  const pointer = useRef<number | null>(null);
  useLayoutEffect(() => {
    const ol = list.current;
    if (!ol) return;
    const observer = new ResizeObserver(() => placeRail(ol));
    observer.observe(ol);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const ol = list.current;
    if (!ol) return;
    const btn = placeRail(ol);
    if (btn && pointer.current !== focus) {
      btn.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      if (ol.contains(document.activeElement) && document.activeElement !== btn) btn.focus({ preventScroll: true });
    }
    pointer.current = null;
  }, [focus, items.length]);

  return (
    <ol ref={list} aria-label={label} className={`${styles.gameMenu} relative grid grid-cols-[minmax(0,1fr)] gap-1 ${className}`}>
      {items.map((item, i) => {
        const active = i === focus;
        return (
          <li key={item.key} className="relative grid min-w-0 grid-cols-[minmax(0,1fr)_auto]" onPointerEnter={(e) => {
            if (e.pointerType === "touch" || active || list.current?.matches(":focus-within")) return;
            pointer.current = i;
            onFocus(i);
          }}>
            {item.section && (
              <span className={`col-span-full mb-1 pl-5 font-meta text-[0.625rem] uppercase tracking-[0.16em] text-fg-subtle ${i > 0 ? "mt-4 border-t border-border pt-3" : ""}`}>
                {item.section}
              </span>
            )}
            <button
              type="button"
              data-menu-item={i}
              aria-current={active ? "true" : undefined}
              onFocus={() => onFocus(i)}
              onClick={item.run}
              className={`flex min-h-14 min-w-0 flex-1 items-center py-2 pl-5 pr-1 text-left transition-colors duration-200 motion-reduce:transition-none ${
                item.danger
                  ? active ? "bg-danger-surface/60 text-danger" : "text-danger/80 hover:text-danger"
                  : active ? "bg-fg/[0.06] text-fg" : "text-fg-muted hover:text-fg"
              }`}
            >
              {/* The focused item's text steps in by moving, not by padding, which laid the menu out every frame. */}
              <span className={`mr-2 flex min-w-0 flex-1 items-center gap-4 transition-transform duration-200 motion-reduce:transition-none ${active ? "translate-x-2" : ""}`}>
                <span aria-hidden="true" className="font-meta w-7 shrink-0 text-[0.6875rem] tracking-[0.14em] text-fg-subtle">
                  {pad(i + 1)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-lg font-bold uppercase leading-tight tracking-[0.02em] [overflow-wrap:anywhere] wide:text-[1.625rem]">
                    {item.label}
                  </span>
                  {item.sub && (
                    <span className="font-meta mt-0.5 block text-[0.625rem] uppercase tracking-[0.12em] text-fg-muted [overflow-wrap:anywhere]">
                      {item.sub}
                    </span>
                  )}
                </span>
                {item.value !== undefined ? (
                  <span className="font-meta flex shrink-0 items-center gap-2 text-xs uppercase tracking-[0.12em]">
                    <span aria-hidden="true" className={active ? "opacity-100" : "opacity-0"}>‹</span>
                    <span className="min-w-[3.5rem] text-center">{item.value}</span>
                    <span aria-hidden="true" className={active ? "opacity-100" : "opacity-0"}>›</span>
                  </span>
                ) : (
                  <span
                    aria-hidden="true"
                    className={`text-2xl transition duration-200 motion-reduce:transition-none ${active ? "translate-x-0 opacity-100" : "-translate-x-2 opacity-0"}`}
                  >
                    {item.external ? "↗" : "→"}
                  </span>
                )}
              </span>
            </button>
            <EditTextButton keys={item.text} shown={item.label} className="w-11" />
          </li>
        );
      })}
    </ol>
  );
}

export function Hints({ parts, className }: { parts: ReactNode[]; className: string }) {
  return (
    <p className={`${className} font-meta hidden text-[0.625rem] uppercase tracking-[0.08em] text-fg-subtle sm:block`}>
      {parts.map((part, i) => (
        <span key={i}>
          {i > 0 && <span aria-hidden="true" className="mx-3">／</span>}
          {part}
        </span>
      ))}
    </p>
  );
}
