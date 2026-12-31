"use client";

import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import { Link, usePathname, useRouter } from "@/i18n/navigation";
import { useHistoryReplace } from "@/hooks/useHistoryReplace";
import LanguageSwitcher from "@/components/LanguageSwitcher";
import ThemeToggle from "@/components/ThemeToggle";
import SiteModeSwitch, { useLeaveFor } from "@/components/SiteModeSwitch";
import { SHAREPOST_STEPS, classicTwin, parentScreen, parseScreen, screenPath, screenTrail, type Screen } from "@/lib/siteMode";
import { photoUrls } from "@/lib/photoUrls";
import { crossFade } from "@/lib/motion";
import { GameMenu, Hints, MENU_SCREENS, Rolling, pad, wrap, type MenuItem } from "./hud";
import { EDIT_TEXT_KEY, EditTextButton, EditTextProvider } from "./editText";
import { AlbumPhotosContext } from "./AlbumPhotosFeed";
import { FieldContext, StageContext, type FieldAlbum, type FieldPick } from "./StageContext";
import { archiveSlice } from "@/app/[locale]/3d/actions";
import { joinSlice, type Archive } from "@/lib/archiveField";
import styles from "./ArchiveSite.module.css";
import { STAGE_CONTEXT, tableColumns, type AlbumPhotos, type ArchiveColumn, type ArchiveFile, type OwnerPalette, type RecentAlbum } from "./types";
import type { ArchiveEngine, EngineMove, EnginePalette } from "./engine";

export type { ArchiveColumn, ArchiveFile, ArchivePrint } from "./types";

type EngineStatus = "loading" | "ready" | "unsupported" | "lost";
type Mode = "archive" | "detail" | "study" | "table" | "photo" | "booking";
type MotionPreference = "system" | "reduced" | "full";
type ThemePreference = "system" | "light" | "dark";

const MOTION_KEY = "album3d-motion";
/** How long the slow-device offer stays up untouched. */
const OFFER_MS = 10_000;

function LoadingPanel() {
  const t = useTranslations("album3d");
  return <main id="main-content" className={styles.menuPanel}><p role="status" className="font-meta text-sm text-fg-muted">{t("loading")}</p></main>;
}

// Keep the browser panels and high-resolution viewer out of unrelated screens.
const loadBrowser = () => import("./AlbumScreens");
const AlbumList = dynamic(() => loadBrowser().then((m) => m.AlbumList));
const AlbumDetail = dynamic(() => loadBrowser().then((m) => m.AlbumDetail));
// The search overlay loads the first time it opens.
const ArchiveIndex = dynamic(() => import("./ArchiveIndex"));
const PhotoScreens = dynamic(() => import("./PhotoScreens"));
const StudyScreen = dynamic(() => import("./StudyScreen"));
const ArchiveShelf = dynamic(() => import("./ArchiveShelf"));

/** Follow the device until the visitor explicitly overrides it. */
function readMotion(): MotionPreference {
  try {
    const saved = localStorage.getItem(MOTION_KEY);
    return saved === "reduced" || saved === "full" ? saved : "system";
  } catch {
    return "system";
  }
}

function prefersReduced(preference: MotionPreference): boolean {
  if (preference !== "system") return preference === "reduced";
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function readTheme(): ThemePreference {
  try {
    const saved = localStorage.getItem("theme");
    return saved === "light" || saved === "dark" ? saved : "system";
  } catch {
    return "system";
  }
}

/** Applies a theme the way ThemeToggle and the root layout's script do. */
function applyTheme(theme: ThemePreference) {
  const root = document.documentElement;
  try {
    if (theme === "system") localStorage.removeItem("theme");
    else localStorage.setItem("theme", theme);
  } catch {
    // The choice still applies for this visit.
  }
  crossFade(() => {
    root.classList.remove("light", "dark");
    if (theme !== "system") root.classList.add(theme);
  });
}

function webglAvailable(canvas: HTMLCanvasElement): boolean {
  try {
    // Three requests alpha for its drawing buffer. Reuse that buffer instead
    // of allocating a second GPU context just to decide if it can render.
    return Boolean(canvas.getContext("webgl2", { ...STAGE_CONTEXT, alpha: true }));
  } catch {
    return false;
  }
}

/** Resolves any CSS colour (hex, rgb, oklch…) to its RGB channels. */
function resolveColor(ctx: CanvasRenderingContext2D, value: string, fallback: string) {
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = fallback;
  ctx.fillStyle = value.trim() || fallback;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return { css: `rgb(${r}, ${g}, ${b})`, luminance: (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 };
}

const STEP_CRUMBS = { board: "crumbBoard", print: "crumbPrint", layout: "crumbLayout", credits: "crumbCredits" } as const;

function readPalette(element: HTMLElement): EnginePalette {
  const style = getComputedStyle(element);
  const probe = document.createElement("canvas");
  probe.width = 1;
  probe.height = 1;
  const ctx = probe.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
  const token = (name: string, fallback: string) => resolveColor(ctx, style.getPropertyValue(name), fallback);
  const page = token("--color-page", "#ece8e0");
  return {
    page: page.css,
    surface: token("--color-surface", "#f4f1ea").css,
    raised: token("--color-raised", "#faf8f3").css,
    control: token("--color-control", "#e4dfd5").css,
    fg: token("--color-fg", "#1f1b16").css,
    subtle: token("--color-fg-subtle", "#7a7064").css,
    accent: token("--color-accent", "#b98b4e").css,
    dark: page.luminance < 0.45,
    fontMeta: style.getPropertyValue("--font-meta").trim() || "monospace",
    fontSans: style.getPropertyValue("--font-sans").trim() || "sans-serif"
  };
}

const NON_TEXT_INPUT = new Set(["checkbox", "radio", "button", "submit", "reset", "color", "file", "image"]);

function isTyping(target: EventTarget | null, key?: string): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement) return !NON_TEXT_INPUT.has(target.type) && (target.type !== "range" || key !== "Escape");
  return target.isContentEditable || target.tagName === "TEXTAREA" || target.tagName === "SELECT";
}

function isInteractive(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && Boolean(target.closest("a, button, input, select, textarea"));
}

/**
 * The 3D site: the platform's albums as a three.js archive (see engine.ts),
 * laid out after RhineLabUI and driven like a game menu.
 *
 * It lives in the /3d layout, so the scene survives every move between
 * screens, and each screen has its own address (see lib/siteMode): a title
 * menu, photographer select, one photographer's menu, album select, the album
 * file and its 360° study. Every control on the canvas has a real button or
 * link in the overlay, so keyboard and screen reader visitors get the same
 * archive without needing the 3D view at all.
 */
export default function ArchiveSite({
  files: loadedFiles,
  columns: loadedColumns,
  recent,
  palettes,
  viewer,
  children
}: {
  files: Archive["files"];
  columns: ArchiveColumn[];
  /** The home screen's recently updated albums, from any photographer. */
  recent: RecentAlbum[];
  /** Photographers' saved site colours, by username. */
  palettes: Record<string, OwnerPalette>;
  /** The signed-in photographer, if any. Platform admins can reword menu text in editing mode. */
  viewer: { username: string; name: string; admin: boolean } | null;
  children?: ReactNode;
}) {
  const t = useTranslations("album3d");
  const tc = useTranslations("common");
  const router = useRouter();
  const route = usePathname();
  // A held arrow key can change prints faster than the browser accepts
  // history updates. Show each print immediately, until the route catches up.
  const { replace, flush } = useHistoryReplace({ leading: true });
  const [printPath, setPrintPath] = useState<{ from: string; to: string } | null>(null);
  const pathname = printPath?.from === route ? printPath.to : route;
  if (printPath && printPath.from !== route) setPrintPath(null);
  const leaveFor = useLeaveFor();
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const previews = useMemo(() => new Map<string, HTMLImageElement>(), []);
  const engineRef = useRef<ArchiveEngine | null>(null);
  const [engine, setEngine] = useState<ArchiveEngine | null>(null);
  // The field as the layout loaded it, plus any photographer an address
  // brought in since. Held for the life of the layout, as the scene is: a
  // refresh that reloads the layout doesn't move files under the scene.
  const [archive, setArchive] = useState<Archive>(() => ({ files: loadedFiles, columns: loadedColumns }));
  const loadedKey = useMemo(() => JSON.stringify([loadedFiles, loadedColumns]), [loadedFiles, loadedColumns]);
  const prevLoadedKey = useRef(loadedKey);
  const { columns } = archive;
  const files = useMemo<ArchiveFile[]>(() => archive.files.map((file) => ({
    ...file,
    prints: file.prints.map((print) => ({ ...print, ...photoUrls(file.id, print.id) }))
  })), [archive.files]);

  // ---------------------------------------------------------------- screen --
  const screen = useMemo<Screen>(() => parseScreen(pathname) ?? { kind: "title" }, [pathname]);
  const columnIndex = "username" in screen ? columns.findIndex((c) => c.username === screen.username) : -1;
  const inAlbum = screen.kind === "album" || screen.kind === "table" || screen.kind === "photo";
  const fileIndex =
    inAlbum && columnIndex >= 0
      ? (columns[columnIndex].fileIndexes.find((i) => files[i]?.slug === screen.slug) ?? -1)
      : -1;
  const [album, setAlbum] = useState<AlbumPhotos | null>(null);
  const albumHere = album && "slug" in screen && album.username === screen.username && album.slug === screen.slug ? album : null;
  const photoIndex = screen.kind === "photo" && albumHere ? albumHere.photos.findIndex((p) => p.id === screen.photoId) : -1;
  // Booking and the poster creators draw their own panels, from their pages (see StageContext).
  const booking = screen.kind === "booking" || screen.kind === "book" || screen.kind === "draw" || screen.kind === "myBooking";
  // A saved poster opens in the Sharepost editor, which needs the easel as the creators do.
  const creator = screen.kind === "cosplan" || screen.kind === "sharepost" || (screen.kind === "studio" && /^poster(?!s)/.test(screen.page));
  // The Dashboard's pages draw their own panels too; its home is a menu.
  const studio = screen.kind === "studio";
  const studioHome = studio && screen.page === "home";
  // A photographer or album the field doesn't hold is asked for (see
  // joinSlice); until the answer comes the screen waits rather than calling it missing.
  const pastField = "username" in screen && !booking && !studio && (columnIndex < 0 || (inAlbum && fileIndex < 0));
  // The Dashboard's home shows only the photographer's own albums, so theirs are asked for the same way.
  const ownPastField = studioHome && columnIndex < 0;
  const sliceKey = pastField || ownPastField ? `${screen.username}/${"slug" in screen ? screen.slug : ""}` : "";
  const [answered, setAnswered] = useState<string[]>([]);
  useEffect(() => {
    if (prevLoadedKey.current === loadedKey) return;
    prevLoadedKey.current = loadedKey;
    setArchive({ files: loadedFiles, columns: loadedColumns });
    setAnswered([]);
  }, [loadedKey, loadedFiles, loadedColumns]);
  const asking = (pastField || ownPastField) && !answered.includes(sliceKey);
  useEffect(() => {
    if (!asking) return;
    archiveSlice(screen.username, "slug" in screen ? screen.slug : undefined)
      .catch(() => null)
      .then((slice) => {
        if (slice) setArchive((current) => joinSlice(current, slice) ?? current);
        setAnswered((done) => [...done, sliceKey]);
      });
    // sliceKey names the screen asked for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sliceKey]);
  const missing = pastField || (screen.kind === "photo" && albumHere !== null && photoIndex < 0);
  const emptyArchive = files.length === 0 && (screen.kind === "photographers" || screen.kind === "albums");
  const mode: Mode = missing || emptyArchive
    ? "archive"
    : booking || creator || (studio && !studioHome)
      ? "booking"
      : screen.kind === "album"
      ? screen.study
        ? "study"
        : "detail"
      : screen.kind === "table" || screen.kind === "photo"
        ? screen.kind
        : "archive";
  const [visitorPreview, setVisitorPreview] = useState(false);
  useEffect(() => setVisitorPreview(false), [pathname]);
  const onSetup = screen.kind === "studio" && screen.page === "setup";
  const overview = missing || emptyArchive || studioHome || MENU_SCREENS.includes(screen.kind);
  // A photographer's own archive lays out their albums instead of the photographer cards.
  const ownArchive = !missing && !visitorPreview && screen.kind === "photographer" && viewer?.username === screen.username;
  const carouselScreen = !missing && !emptyArchive && !ownArchive && (screen.kind === "photographers" || screen.kind === "photographer");
  // One photographer's albums keep to their lane, so a visitor can't wander
  // into someone else's by accident. The Dashboard's home keeps to the
  // photographer's own, or to none (a column past the last) while they have
  // no published album.
  const lane = missing
    ? -1
    : screen.kind === "albumSelect" || screen.kind === "album"
      ? columnIndex
      : studioHome
        ? columnIndex >= 0 ? columnIndex : columns.length
        : -1;
  // On phones the scene behind a visitor's pages (and Studio photo manager)
  // is only a backdrop and the page takes the screen. The 360° view, the prize
  // draw's deck, the creators' easel, home field and photographer card keep it.
  const studioPhotos = studio && screen.page === "photos";
  const backdrop =
    mode !== "study" &&
    !creator &&
    (!studio || studioPhotos) &&
    screen.kind !== "draw" &&
    screen.kind !== "title" &&
    screen.kind !== "photographer";

  // Inside a photographer's address the site wears their colours, as their
  // classic site does, and their Dashboard follows its own setting. Every
  // other screen (menus, sign-in, the carousel, the creators) wears the
  // signed-in photographer's colours, or the platform's for visitors.
  const visiting = "username" in screen && screen.kind !== "photographer" ? screen.username : undefined;
  const addressPalette = visiting ? palettes[visiting] : undefined;
  const palette =
    screen.kind === "studio"
      ? addressPalette?.dashboard ? addressPalette : undefined
      : visiting ? addressPalette : viewer ? palettes[viewer.username] : undefined;

  // Portrait visitors use the HTML light table and full-screen photo.
  // A direct link can skip Three entirely. On rotation or return, resume
  // the same canvas and apply the current album and focus.
  const [portrait, setPortrait] = useState(true);
  useLayoutEffect(() => {
    const media = window.matchMedia("(max-aspect-ratio: 105/100)");
    const update = () => setPortrait(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const htmlPrints = portrait && (mode === "table" || mode === "photo");

  const [status, setStatus] = useState<EngineStatus>("loading");
  const [offer, setOffer] = useState<"reduce" | "classic" | null>(null);
  // The offer sits over the first of a screen's content on phones, so it
  // goes by itself after a while unless a finger, the mouse or focus is on it.
  const [offerHeld, setOfferHeld] = useState(false);
  useEffect(() => {
    if (!offer) setOfferHeld(false);
    if (!offer || offerHeld) return;
    const timer = window.setTimeout(() => setOffer(null), OFFER_MS);
    return () => window.clearTimeout(timer);
  }, [offer, offerHeld]);
  const [selected, setSelected] = useState(() => {
    if (fileIndex >= 0) return fileIndex;
    if (columnIndex >= 0) return columns[columnIndex].fileIndexes[0] ?? 0;
    return 0;
  });
  const [menuFocus, setMenuFocus] = useState(0);
  const [exploded, setExploded] = useState(false);
  const [studyFocus, setStudyFocus] = useState(0);
  const [indexOpen, setIndexOpen] = useState(false);
  const [indexUsed, setIndexUsed] = useState(false);
  useEffect(() => {
    if (indexOpen) setIndexUsed(true);
  }, [indexOpen]);
  const [touch, setTouch] = useState(false);
  // No previous selection on first entry, even though print 0 is highlighted.
  const [savedPrint, setTableFocus] = useState<number | null>(null);
  const tableFocus = savedPrint ?? 0;
  const [gridCols, setGridCols] = useState<1 | 2>(2);
  // The opened print is in place, so the photo screen can fade its image in.
  const [printUp, setPrintUp] = useState(false);
  // The album under the mouse on the Dashboard's home, or -1 (see the engine's setBrowse).
  const [hoverFile, setHoverFile] = useState(-1);
  const [motion, setMotion] = useState<MotionPreference>("system");
  const motionRef = useRef(motion);
  motionRef.current = motion;
  const [theme, setTheme] = useState<ThemePreference>("system");
  // Editing mode, which Settings offers platform admins. Kept for the browser, like Motion.
  const [editingText, setEditingText] = useState(false);
  const canEditText = Boolean(viewer?.admin);
  const locale = useLocale();
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  const file = files[selected];
  const column = file ? columns[file.column] : undefined;
  const slot = column ? Math.max(0, column.fileIndexes.indexOf(selected)) : 0;
  const ready = status === "ready";
  const here = columnIndex >= 0 ? columns[columnIndex] : undefined;

  // The address picks the file: an album opens it, a photographer moves to
  // their lane unless the selection is already in it.
  useLayoutEffect(() => {
    if (fileIndex >= 0) setSelected(fileIndex);
    else if (columnIndex >= 0 && files[selectedRef.current]?.column !== columnIndex) {
      setSelected(columns[columnIndex].fileIndexes[0] ?? 0);
    }
    setMenuFocus(screen.kind === "photographers" && columnIndex < 0 ? (files[selectedRef.current]?.column ?? 0) : 0);
    if (screen.kind === "album" && screen.study) {
      setExploded(false);
      setStudyFocus(0);
    }
    // Again when an address's photographer joins the archive (see joinSlice).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname, archive]);
  // A photo's address puts the light table's focus on it, so Esc lands there.
  useLayoutEffect(() => {
    if (photoIndex >= 0) setTableFocus(photoIndex);
  }, [photoIndex]);
  useEffect(() => {
    if (!albumHere) setTableFocus(null);
  }, [albumHere]);

  useEffect(() => {
    setMotion(readMotion());
    setTheme(readTheme());
    try {
      setEditingText(localStorage.getItem(EDIT_TEXT_KEY) === "on");
    } catch {
      // Editing mode starts off.
    }
  }, []);

  // The page's own motion follows the same choice as the scene's, through
  // <html data-motion> (see globals.css), so a visitor who keeps full motion
  // on a device that asks for less still sees panels move with the scene.
  useEffect(() => {
    const html = document.documentElement;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => {
      const reduced = prefersReduced(motion);
      html.dataset.motion = reduced ? "reduced" : "full";
      engineRef.current?.setReducedMotion(reduced);
    };
    apply();
    media.addEventListener("change", apply);
    return () => {
      media.removeEventListener("change", apply);
      delete html.dataset.motion;
    };
  }, [motion]);

  // Moving between photographers in album select rewrites the address, so a
  // shared link always names the photographer on screen.
  useEffect(() => {
    if (screen.kind !== "albumSelect" || !column || column.username === screen.username) return;
    router.replace(screenPath({ kind: "albumSelect", username: column.username }), { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  const trail = useRef<string[]>([]);
  useLayoutEffect(() => {
    trail.current = screenTrail(trail.current, pathname, screen);
  }, [pathname, screen]);

  // Let React keep the current screen usable until the next one is ready.
  // Start the route request on the input frame, even on a slow connection.
  const [navigating, navigate] = useTransition();
  const dirtyRef = useRef<string | null>(null);
  const setDirty = useCallback((msg: string | null) => {
    dirtyRef.current = msg;
  }, []);
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (!dirtyRef.current) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, []);

  const confirmExit = useCallback(() => {
    if (dirtyRef.current && !window.confirm(dirtyRef.current)) return false;
    dirtyRef.current = null;
    return true;
  }, []);

  const go = useCallback(
    (next: Screen) => {
      const href = screenPath(next);
      if (href === pathname) return;
      if (!confirmExit()) return;
      flush();
      navigate(() => router.push(href, { scroll: false }));
    },
    [router, pathname, confirmExit, flush]
  );

  const localBack = useRef<(() => void) | null>(null);
  const setBackHandler = useCallback((handler: (() => void) | null) => {
    localBack.current = handler;
  }, []);
  const back = useCallback(() => {
    if (localBack.current) return localBack.current();
    if (screen.kind === "photo" && history.state?.fromLightTable) {
      flush();
      history.back();
      return;
    }
    const steps = trail.current;
    const prev = steps.length >= 2 ? parseScreen(steps[steps.length - 2]) : null;
    const target = prev ?? (missing ? { kind: "title" as const } : parentScreen(screen));
    if (target) go(target);
  }, [missing, screen, go, flush]);

  // ------------------------------------------------------------- selection --
  /** Select a file; the same file again still moves to the picked card. */
  const choose = useCallback((index: number) => {
    if (index === selectedRef.current) engineRef.current?.select(index);
    else setSelected(index);
  }, []);

  const step = useCallback(
    (axis: EngineMove["axis"], direction: EngineMove["direction"]) => {
      const engine = engineRef.current;
      // The scene knows which card sits next to the selected one on its
      // endless grid; without it, walk the photographer lists instead.
      if (engine) {
        choose(engine.neighbour({ axis, direction }));
        return;
      }
      const current = files[selectedRef.current];
      if (!current) return;
      const from = columns[current.column].fileIndexes;
      const at = from.indexOf(selectedRef.current);
      if (axis === "file") choose(from[wrap(at + direction, from.length)]);
      else {
        const to = columns[wrap(current.column + direction, columns.length)].fileIndexes;
        choose(to[Math.min(at, to.length - 1)]);
      }
    },
    [files, columns, choose]
  );

  const openDetail = useCallback(
    (index: number) => {
      const target = files[index];
      if (!target) return;
      choose(index);
      go({ kind: "album", username: columns[target.column].username, slug: target.slug, study: false });
    },
    [files, columns, choose, go]
  );

  /** An album's light table; the raised album comes apart on the way. */
  const openTable = useCallback(
    (username: string, slug: string) => {
      const engine = engineRef.current;
      const table = { kind: "table", username, slug } as const;
      // On phones the panel covers the animation. Only run the physical
      // opening where it's visible, overlapping the request on wide screens.
      if (!engine || mode !== "detail" || portrait) return go(table);
      router.prefetch(screenPath(table));
      engine.openAlbum(() => go(table));
    },
    [mode, go, router, portrait]
  );

  /** Photographer select: the focused name brings its lane into view. */
  const focusPhotographer = useCallback(
    (index: number) => {
      setMenuFocus(index);
      const first = columns[index]?.fileIndexes[0];
      if (first !== undefined) choose(first);
    },
    [columns, choose]
  );

  const switchPhotographer = useCallback(
    (direction: 1 | -1) => {
      if (columnIndex < 0 || columns.length < 2) return;
      const next = columns[wrap(columnIndex + direction, columns.length)];
      router.replace(screenPath({ kind: "photographer", username: next.username }), { scroll: false });
    },
    [columnIndex, columns, router]
  );

  /** A photographer card in the carousel: focus it, or open it once focused. */
  const onCard = useCallback(
    (index: number, open: boolean) => {
      const target = wrap(index, columns.length);
      const card = columns[target];
      if (!card) return;
      if (screen.kind === "photographer") {
        if (open && target === columnIndex) go({ kind: "albumSelect", username: card.username });
        else if (target !== columnIndex) router.replace(screenPath({ kind: "photographer", username: card.username }), { scroll: false });
        return;
      }
      focusPhotographer(target);
      if (open) go({ kind: "photographer", username: card.username });
    },
    [columns, screen.kind, columnIndex, go, router, focusPhotographer]
  );

  // The light table and its photo screens share an already-loaded album.
  // Update the App Router pathname locally for those known prints only.
  // Direct links still go through the server's visibility and 404 checks.
  const showPrint = useCallback((index: number) => {
    const photo = albumHere?.photos[index];
    if (!photo || (screen.kind !== "table" && screen.kind !== "photo")) return;
    const to = screenPath({
      kind: "photo", username: screen.username, slug: screen.slug, photoId: photo.id
    });
    const url = new URL(`/${locale}${to}`, location.origin);
    if (screen.kind === "table") {
      history.pushState({ fromLightTable: true }, "", url);
    } else {
      setPrintPath({ from: route, to });
      replace(url, { fromLightTable: !!history.state?.fromLightTable });
    }
  }, [albumHere, screen, locale, route, replace]);

  /** A print on the light table: focus it, or open its photo screen. */
  const onPrint = useCallback(
    (index: number, open: boolean) => {
      if (!albumHere || albumHere.photos.length === 0 || !("slug" in screen)) return;
      const target = Math.max(0, Math.min(albumHere.photos.length - 1, index));
      setTableFocus(target);
      if (open) showPrint(target);
    },
    [albumHere, screen, showPrint]
  );

  /** ← → on the photo screen walk the album without stacking history. */
  const stepPhoto = useCallback(
    (direction: 1 | -1) => showPrint(photoIndex + direction),
    [showPrint, photoIndex]
  );

  // Latest callbacks for the engine, which is created once.
  const enterAlbum = useCallback(() => {
    if (screen.kind === "album" && !screen.study) openTable(screen.username, screen.slug);
  }, [screen, openTable]);
  const handlers = useRef({ step, openDetail, choose, onCard, onPrint, enterAlbum });
  useEffect(() => {
    handlers.current = { step, openDetail, choose, onCard, onPrint, enterAlbum };
  }, [step, openDetail, choose, onCard, onPrint, enterAlbum]);

  // The archive fills the screen and never scrolls, but iOS can leave the page
  // scrolled by part of the keyboard's height once it closes: the header
  // goes up out of view and a strip of empty page shows under the panel.
  // Put the page back whenever nothing is being typed in.
  useEffect(() => {
    const viewport = window.visualViewport;
    let frame = 0;
    const settle = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // The empty archive is an ordinary page; a zoomed-in reader pans on purpose.
        if (!rootRef.current || isTyping(document.activeElement)) return;
        if (viewport && Math.abs(viewport.scale - 1) > 0.01) return;
        if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
      });
    };
    viewport?.addEventListener("resize", settle);
    window.addEventListener("scroll", settle, { passive: true });
    document.addEventListener("focusout", settle);
    return () => {
      cancelAnimationFrame(frame);
      viewport?.removeEventListener("resize", settle);
      window.removeEventListener("scroll", settle);
      document.removeEventListener("focusout", settle);
    };
  }, []);

  // ----------------------------------------------------------------- engine --
  // Create the engine once per archive; three.js loads only after the overlay
  // is up. An address past the field waits for its answer before the first
  // scene, rather than building it twice.
  const waiting = (asking || htmlPrints) && status === "loading";
  useEffect(() => {
    const canvas = canvasRef.current;
    const root = rootRef.current;
    if (!canvas || !root || waiting) return;
    // A grown archive builds a new scene; the effects that drive it wait for it to be ready again.
    setStatus("loading");
    const coarse = window.matchMedia("(pointer: coarse)").matches;
    setTouch(coarse);
    if (!webglAvailable(canvas)) {
      setStatus("unsupported");
      return;
    }
    let disposed = false;

    import("./engine")
      .then(({ createArchiveEngine }) => {
        if (disposed) return;
        const next = createArchiveEngine(canvas, {
          previews,
          files: files.map((f) => ({
            column: f.column,
            title: f.title,
            owner: columns[f.column]?.name ?? "",
            prints: f.prints
          })),
          columns: columns.map((c) => c.fileIndexes),
          palette: readPalette(root),
          reducedMotion: prefersReduced(readMotion()),
          lowPower: coarse || window.innerWidth < 768,
          archiveLabel: t("archiveLabel"),
          onPick: (index) => handlers.current.choose(index),
          onOpen: (index) => handlers.current.openDetail(index),
          onEnter: () => handlers.current.enterAlbum(),
          onStep: (move) => handlers.current.step(move.axis, move.direction),
          cards: columns.map((c) => {
            const cover = files[c.fileIndexes[0]]?.prints[0];
            return {
              name: c.name,
              username: c.username,
              meta: t("rosterSub", { albums: c.albumCount, photos: c.photoCount }),
              cover: cover ? { thumb: cover.thumb, med: cover.med } : null
            };
          }),
          onCard: (index, open) => handlers.current.onCard(index, open),
          onPrint: (index, open) => handlers.current.onPrint(index, open),
          onRaised: setPrintUp,
          onStudyPick: setStudyFocus,
          onHover: setHoverFile,
          onTrouble: (kind) => {
            if (kind === "restored") setStatus("ready");
            else if (kind === "lost") setStatus("lost");
            else setOffer(prefersReduced(motionRef.current) ? "classic" : "reduce");
          }
        });
        engineRef.current = next;
        setEngine(next);
        setStatus("ready");
      })
      .catch(() => {
        if (!disposed) setStatus("unsupported");
      });

    // Follow the theme toggle, the admin's public palette and a
    // photographer's own, which comes and goes on the root (see `palette`).
    // The scene's colours spread; the page's cross-fade with the theme
    // toggles (see crossFade) and change under the panels' own fade between
    // photographers.
    const syncPalette = () => {
      // The theme class lands before the new custom properties apply.
      requestAnimationFrame(() => engineRef.current?.setPalette(readPalette(root)));
    };
    const observer = new MutationObserver(syncPalette);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    observer.observe(root, { attributes: true, attributeFilter: ["class", "style"] });
    const scheme = window.matchMedia("(prefers-color-scheme: dark)");
    scheme.addEventListener("change", syncPalette);

    return () => {
      disposed = true;
      scheme.removeEventListener("change", syncPalette);
      observer.disconnect();
      engineRef.current?.dispose();
      engineRef.current = null;
      setEngine(null);
    };
    // Rebuilt only when an address brings more of the archive in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [archive, waiting]);

  useLayoutEffect(() => {
    engine?.setPaused(htmlPrints);
  }, [engine, htmlPrints]);

  const activeEngine = ready && !htmlPrints ? engine : null;

  useEffect(() => {
    activeEngine?.select(selected);
  }, [selected, activeEngine]);

  // The Dashboard's scenes load while the browser is idle, so none waits on its first visit.
  useEffect(() => {
    if (!activeEngine || !studio) return;
    const load = () => activeEngine.prefetchStages();
    if (window.requestIdleCallback) {
      const id = window.requestIdleCallback(load);
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(load, 1200);
    return () => window.clearTimeout(id);
  }, [activeEngine, studio]);

  // Which stage the scene shows: the carousel for photographers, the light
  // table for an album's photos, the study, or the archive field.
  const carouselFocus = screen.kind === "photographer" ? columnIndex : menuFocus;
  const tableKey = albumHere ? `${albumHere.username}/${albumHere.slug}` : "";
  useEffect(() => {
    if (!activeEngine) return;
    if (carouselScreen && columns.length > 0) {
      activeEngine.showCarousel(Math.max(0, carouselFocus), screen.kind === "photographer");
      return;
    }
    // The album cards are ArchiveShelf's.
    if (ownArchive) return;
    if ((mode === "table" || mode === "photo") && albumHere) {
      activeEngine.showTable(tableKey, albumHere.photos, mode === "photo" ? Math.max(0, photoIndex) : tableFocus, mode === "photo");
      return;
    }
    if (mode === "table" || mode === "photo" || mode === "booking") return;
    if (mode === "study") {
      activeEngine.openStudy(selectedRef.current);
      return;
    }
    activeEngine.showField();
    activeEngine.setOverview(overview);
    activeEngine.setDetail(mode === "detail");
    // albumHere changes only with tableKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, overview, activeEngine, carouselScreen, columns.length, carouselFocus, screen.kind, tableKey, tableFocus, photoIndex, ownArchive]);

  useEffect(() => {
    activeEngine?.setLane(lane);
  }, [lane, activeEngine]);

  // The home screen ejects the recently updated albums from the field, and a tap opens one.
  const home = !missing && screen.kind === "title";
  const featured = useMemo(() => recent.map((album) => files.findIndex((f) => f.id === album.id)).filter((index) => index >= 0), [recent, files]);
  const [preview, setPreview] = useState(-1);
  const featuredFile = files[preview >= 0 && featured.includes(preview) ? preview : featured.includes(hoverFile) ? hoverFile : featured[0]];
  useEffect(() => {
    activeEngine?.setFeatured(home ? featured : []);
    if (!home) setHoverFile(-1);
  }, [home, featured, activeEngine]);

  // The Dashboard's home lets the photographer's own albums be browsed, and a click opens one.
  const browsable = studioHome && !missing && columnIndex >= 0;
  useEffect(() => {
    activeEngine?.setBrowse(browsable);
    if (!browsable) setHoverFile(-1);
  }, [browsable, activeEngine]);

  useEffect(() => {
    activeEngine?.setReducedMotion(prefersReduced(motion));
  }, [motion, activeEngine]);

  useEffect(() => {
    activeEngine?.setBackdrop(backdrop);
  }, [backdrop, activeEngine]);

  useEffect(() => {
    if (activeEngine && mode === "study") activeEngine.setExploded(exploded);
  }, [exploded, mode, activeEngine]);

  useEffect(() => {
    if (activeEngine && mode === "study") activeEngine.setStudyFocus(studyFocus);
  }, [studyFocus, mode, activeEngine]);

  // ------------------------------------------------------------------ menus --
  const titleMenu: MenuItem[] = [
    {
      key: "photographers",
      label: t("menuPhotographers"),
      sub: t("menuPhotographersSub", { count: columns.length }),
      text: ["album3d.menuPhotographers", "album3d.menuPhotographersSub"],
      run: () => go({ kind: "photographers" })
    },
    ...(files.length > 0
      ? [
          {
            key: "albums",
            label: t("menuAllAlbums"),
            sub: t("menuAllAlbumsSub", { count: files.length }),
            text: ["album3d.menuAllAlbums", "album3d.menuAllAlbumsSub"],
            run: () => go({ kind: "albums" })
          }
        ]
      : []),
    { key: "cosplan", label: t("menuCosplan"), sub: t("menuCosplanSub"), text: ["album3d.menuCosplan", "album3d.menuCosplanSub"], run: () => go({ kind: "cosplan" }) },
    { key: "poster", label: t("menuPoster"), sub: t("menuPosterSub"), text: ["album3d.menuPoster", "album3d.menuPosterSub"], run: () => go({ kind: "sharepost" }) },
    // Signed in, this opens the account's menu: their archive, Dashboard and sign out.
    {
      key: "login",
      label: viewer ? t("menuMySite") : t("menuSignIn"),
      sub: viewer ? `@${viewer.username}` : t("menuLoginSub"),
      text: [viewer ? "album3d.menuMySite" : "album3d.menuSignIn", "album3d.menuLoginSub"],
      run: () => go({ kind: "login" })
    },
    { key: "settings", label: t("menuSettings"), sub: t("menuSettingsSub"), text: ["album3d.menuSettings", "album3d.menuSettingsSub"], run: () => go({ kind: "settings" }) }
  ];

  // Settings change in place: Enter or → steps forward, ← steps back.
  const cycle = <T,>(values: readonly T[], current: T, direction: number) =>
    values[wrap(values.indexOf(current) + direction, values.length)];
  const THEMES = ["system", "light", "dark"] as const;
  const MOTIONS = ["full", "reduced", "system"] as const;
  const setThemeTo = (next: ThemePreference) => {
    applyTheme(next);
    setTheme(next);
  };
  const setMotionTo = (next: MotionPreference) => {
    try {
      localStorage.setItem(MOTION_KEY, next);
    } catch {
      // The choice still applies for this visit.
    }
    setMotion(next);
    setOffer(null);
  };
  const settings: (MenuItem & { adjust: (direction: number) => void })[] = [
    {
      key: "language",
      label: t("settingLanguage"),
      sub: t("settingLanguageSub"),
      text: ["album3d.settingLanguage", "album3d.settingLanguageSub"],
      value: locale === "zh" ? "中文" : "English",
      adjust: () => router.replace(pathname + location.search + location.hash, { locale: locale === "zh" ? "en" : "zh", scroll: false }),
      run: () => undefined
    },
    {
      key: "theme",
      label: t("settingTheme"),
      sub: t("settingThemeSub"),
      text: ["album3d.settingTheme", "album3d.settingThemeSub"],
      value: t(`theme_${theme}`),
      adjust: (direction) => setThemeTo(cycle(THEMES, theme, direction)),
      run: () => undefined
    },
    {
      key: "motion",
      label: t("settingMotion"),
      sub: t("settingMotionSub"),
      text: ["album3d.settingMotion", "album3d.settingMotionSub"],
      value: t(`motion_${motion}`),
      adjust: (direction) => setMotionTo(cycle(MOTIONS, motion, direction)),
      run: () => undefined
    },
    ...(canEditText
      ? [
          {
            key: "editText",
            label: t("settingEditText"),
            sub: t("settingEditTextSub"),
            text: ["album3d.settingEditText", "album3d.settingEditTextSub"],
            value: t(editingText ? "studioOn" : "studioOff"),
            adjust: () => {
              try {
                localStorage.setItem(EDIT_TEXT_KEY, editingText ? "off" : "on");
              } catch {
                // The choice still applies for this visit.
              }
              setEditingText(!editingText);
            },
            run: () => undefined
          }
        ]
      : [])
  ];
  for (const item of settings) item.run = () => item.adjust(1);

  const rosterMenu: MenuItem[] = columns.map((c, i) => ({
    key: c.username,
    label: c.name,
    sub: t("rosterSub", { albums: c.albumCount, photos: c.photoCount }),
    run: () => {
      focusPhotographer(i);
      go({ kind: "photographer", username: c.username });
    }
  }));

  const photographerMenu: MenuItem[] = here
    ? [
        {
          key: "albums",
          label: t("menuAlbums"),
          sub: t("menuAllAlbumsSub", { count: here.fileIndexes.length }),
          text: ["album3d.menuAlbums", "album3d.menuAllAlbumsSub"],
          run: () => go({ kind: "albumSelect", username: here.username })
        },
        ...(here.bookingEnabled
          ? [
              {
                key: "booking",
                label: t("menuBooking"),
                sub: t("menuBookingSub"),
                text: ["album3d.menuBooking", "album3d.menuBookingSub"],
                run: () => go({ kind: "booking", username: here.username })
              }
            ]
          : [])
      ]
    : [];

  const activeMenu: MenuItem[] = missing || emptyArchive
    ? []
    : screen.kind === "title"
      ? titleMenu
      : screen.kind === "settings"
        ? settings
        : screen.kind === "photographers"
          ? rosterMenu
          : screen.kind === "photographer" && !ownArchive
            ? photographerMenu
            : [];
  const canIndex = files.length > 0 && (mode === "archive" || carouselScreen || ownArchive) && !studio;

  // -------------------------------------------------------------- keyboard --
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (indexOpen || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTyping(e.target, e.key) || e.isComposing || document.querySelector('[role="dialog"]:not([inert])')) return;
      if (e.key === "Escape") {
        if ((screen.kind === "title" && !missing) || onSetup) return;
        e.preventDefault();
        back();
        return;
      }
      if (e.key === "/" && canIndex) {
        e.preventDefault();
        setIndexOpen(true);
        return;
      }
      // One's own archive page has its overview's menu, and the album cards take ← → (see ArchiveShelf).
      if (ownArchive) return;
      const clearFocus = () => {
        if (isInteractive(e.target) && !(e.target as HTMLElement | null)?.closest?.("[data-menu-item]")) {
          (e.target as HTMLElement | null)?.blur?.();
        }
      };
      if (activeMenu.length > 0) {
        const move = (delta: number) => {
          e.preventDefault();
          clearFocus();
          const next = wrap(menuFocus + delta, activeMenu.length);
          if (screen.kind === "photographers") focusPhotographer(next);
          else setMenuFocus(next);
        };
        if (e.key === "ArrowUp") return move(-1);
        if (e.key === "ArrowDown") return move(1);
        // The carousel runs left to right, so ← → move it too.
        if (screen.kind === "photographers" && e.key === "ArrowLeft") return move(-1);
        if (screen.kind === "photographers" && e.key === "ArrowRight") return move(1);
        if (screen.kind === "settings" && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
          e.preventDefault();
          clearFocus();
          settings[menuFocus]?.adjust(e.key === "ArrowLeft" ? -1 : 1);
          return;
        }
        if (screen.kind === "photographer" && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
          e.preventDefault();
          clearFocus();
          switchPhotographer(e.key === "ArrowLeft" ? -1 : 1);
          return;
        }
        if (e.key === "Enter" && !isInteractive(e.target)) {
          e.preventDefault();
          activeMenu[menuFocus]?.run();
        }
        return;
      }
      // The login screen's form and menu, and the Dashboard's, take their own keys.
      if (screen.kind === "login" || studio) return;
      if (mode === "table" && albumHere && albumHere.photos.length > 0) {
        const grid = document.querySelector<HTMLElement>("[data-print-grid]");
        const columnsAcross = grid?.offsetWidth ? gridCols : tableColumns(window.innerWidth, window.innerHeight);
        const moves: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columnsAcross, ArrowDown: columnsAcross };
        if (e.key in moves) {
          e.preventDefault();
          if (!(e.target as Element)?.closest?.("[data-print-grid]")) clearFocus();
          onPrint(tableFocus + moves[e.key], false);
        } else if (e.key === "Enter" && !isInteractive(e.target)) {
          e.preventDefault();
          onPrint(tableFocus, true);
        }
        return;
      }
      if (mode === "photo") {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          stepPhoto(e.key === "ArrowLeft" ? -1 : 1);
        }
        return;
      }
      if (mode === "detail" && e.key === "Enter" && !isInteractive(e.target) && screen.kind === "album") {
        e.preventDefault();
        openTable(screen.username, screen.slug);
        return;
      }
      if (mode !== "archive" || files.length === 0) return;
      const keys: Record<string, () => void> = {
        ArrowUp: () => step("file", -1),
        ArrowDown: () => step("file", 1),
        ...(lane < 0 && {
          ArrowLeft: () => step("column", -1),
          ArrowRight: () => step("column", 1)
        })
      };
      if (e.key === "Enter" && !isInteractive(e.target)) {
        e.preventDefault();
        openDetail(selectedRef.current);
        return;
      }
      const action = keys[e.key];
      if (!action) return;
      e.preventDefault();
      clearFocus();
      action();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [indexOpen, canIndex, mode, files.length, step, back, activeMenu, settings, menuFocus, screen, missing, onSetup, focusPhotographer, switchPhotographer, ownArchive, openDetail, albumHere, tableFocus, gridCols, onPrint, stepPhoto, go, openTable, lane]);

  const key = useCallback(
    (name: "move" | "confirm" | "back" | "sides" | "alt") => ({ move: "↑ ↓", confirm: "ENTER", back: "ESC", sides: "← →", alt: "/" })[name],
    []
  );
  const stage = useMemo(
    () => ({ engine: activeEngine, go, path: screenPath, back, key, touch, setDirty, setBackHandler, preview: visitorPreview, setPreview: setVisitorPreview }),
    [activeEngine, go, back, key, touch, setDirty, setBackHandler, visitorPreview]
  );
  const fieldPick = useMemo((): FieldPick | null => {
    if ((!studioHome && !ownArchive) || missing) return null;
    // Only ever one of the photographer's own.
    const named = (index: number): FieldAlbum | null => {
      const album = files[index];
      return album && album.column === columnIndex
        ? { index, title: album.title, date: album.dateLabel, photos: album.photoCount }
        : null;
    };
    const indexes = here?.fileIndexes ?? [];
    return {
      live: status !== "unsupported" && status !== "lost",
      // Still asking for the photographer's albums, so not yet known to be none.
      empty: columnIndex < 0 && !asking,
      hovered: hoverFile >= 0 ? named(hoverFile) : null,
      resting: named(selected),
      open: openDetail,
      step: (direction) => {
        if (ownArchive && indexes.length > 0) {
          const at = Math.max(0, indexes.indexOf(selected));
          choose(indexes[wrap(at + direction, indexes.length)]);
        } else {
          step("file", direction);
        }
      }
    };
  }, [studioHome, ownArchive, missing, asking, files, columnIndex, here, status, hoverFile, selected, openDetail, choose, step]);

  // ----------------------------------------------------------------- render --
  const metaLabel = "font-meta text-[0.625rem] uppercase tracking-[0.16em] text-fg-subtle";
  const square = "grid h-11 w-11 shrink-0 place-items-center text-2xl transition hover:bg-accent-surface";
  // Above the heading's right end, so the heading keeps its line breaks in editing mode.
  const editHeading = "absolute bottom-full right-0 h-9 w-9";
  const albumsHere = screen.kind === "albumSelect" || (inAlbum && !missing);

  // Where the visitor is, as a trail of links back up the screens.
  const crumbs: { label: string; href?: string }[] = [{ label: t("crumbMenu"), href: screenPath({ kind: "title" }) }];
  if (screen.kind === "albums") crumbs.push({ label: t("menuAllAlbums") });
  if (screen.kind === "studio") {
    // The Dashboard's crumbs climb its own tree, so each page's parents link.
    const trail: Extract<Screen, { kind: "studio" }>[] = [];
    for (let at: Screen | null = screen; at?.kind === "studio"; at = parentScreen(at)) trail.unshift(at);
    for (const at of trail) {
      // Each page's crumb is album3d.studioCrumbs.<page>.
      crumbs.push({ label: t(`studioCrumbs.${at.page}`), href: at === screen ? undefined : screenPath(at) });
    }
  } else if (here && !missing) {
    crumbs.push({ label: t("menuPhotographers"), href: screenPath({ kind: "photographers" }) });
    crumbs.push({ label: here.name, href: screenPath({ kind: "photographer", username: here.username }) });
    if (albumsHere) crumbs.push({ label: t("menuAlbums"), href: screenPath({ kind: "albumSelect", username: here.username }) });
    if (inAlbum && "slug" in screen && file) crumbs.push({ label: file.title, href: screenPath({ kind: "album", username: here.username, slug: screen.slug, study: false }) });
    if (screen.kind === "album" && screen.study) crumbs.push({ label: t("study") });
    if (screen.kind === "table" || screen.kind === "photo") {
      crumbs.push({ label: t("lightTable"), href: screenPath({ kind: "table", username: here.username, slug: screen.slug }) });
    }
    if (screen.kind === "photo" && photoIndex >= 0) crumbs.push({ label: t("printCount", { current: pad(photoIndex + 1), total: pad(albumHere?.photos.length ?? 0) }) });
  } else if (booking) {
    crumbs.push({ label: t("menuPhotographers"), href: screenPath({ kind: "photographers" }) });
    crumbs.push({ label: `@${screen.username}`, ...(here ? { href: screenPath({ kind: "photographer", username: screen.username }) } : {}) });
  } else if (screen.kind === "photographers") crumbs.push({ label: t("menuPhotographers") });
  if (booking && !missing) {
    crumbs.push({ label: t("menuBooking"), href: screenPath({ kind: "booking", username: screen.username }) });
    if (screen.kind !== "booking") crumbs.push({ label: t(screen.kind === "draw" ? "crumbDraw" : screen.kind === "myBooking" ? "crumbMyBooking" : "crumbSchedule") });
  }
  else if (screen.kind === "settings") crumbs.push({ label: t("menuSettings") });
  else if (screen.kind === "login") crumbs.push({ label: t(viewer ? "menuMySite" : "menuSignIn") });
  else if (screen.kind === "cosplan" || screen.kind === "sharepost") {
    crumbs.push({ label: t(screen.kind === "cosplan" ? "menuCosplan" : "menuPoster"), href: screenPath({ kind: screen.kind }) });
    if (screen.kind === "cosplan" && screen.step === "print") crumbs.push({ label: t("crumbBoard"), href: screenPath({ kind: "cosplan", step: "board" }) });
    if (screen.kind === "sharepost" && screen.step) {
      for (const step of SHAREPOST_STEPS.slice(0, SHAREPOST_STEPS.indexOf(screen.step) + 1)) {
        crumbs.push({ label: t(STEP_CRUMBS[step]), href: screenPath({ kind: "sharepost", step }) });
      }
    } else if (screen.step) {
      crumbs.push({ label: t(STEP_CRUMBS[screen.step]) });
    }
  }
  crumbs[crumbs.length - 1].href = undefined;

  const studyHeader = mode === "study";
  const phoneCreator = touch && (screen.kind === "sharepost" || (screen.kind === "cosplan" && screen.step === "board"));
  // Lists, menus and the photo viewer work with HTML alone. Only the easel
  // and the exploded 360° view need a replacement when WebGL is unavailable.
  const flat = status === "unsupported" || status === "lost";
  const fallback = flat && ((creator && !phoneCreator) || studyHeader);

  return (
    <AlbumPhotosContext.Provider value={setAlbum}>
    <StageContext.Provider value={stage}>
    <FieldContext.Provider value={fieldPick}>
    <div
      ref={rootRef}
      className={`${styles.root} album3d relative h-dvh w-full bg-page text-fg ${palette?.className ?? ""}`}
      style={palette?.style}
      aria-busy={navigating || undefined}
      data-backdrop={backdrop || undefined}
      data-flat={flat || undefined}
      data-dialog-portal-root=""
    >
      {/* Inside the root, so the editor takes the page's palette. */}
      <EditTextProvider editing={canEditText && editingText}>
      <div
        aria-hidden="true"
        hidden={htmlPrints}
        className={`${styles.stage} absolute inset-0 transition-opacity duration-500 motion-reduce:transition-none ${ready ? "opacity-100" : "opacity-0"}`}
      >
        <canvas ref={canvasRef} className="block h-full w-full touch-none select-none" />
      </div>

      {mode !== "study" && (
        <div
          aria-hidden="true"
          className={styles.shade}
          data-detail={mode === "detail" || mode === "photo"}
          data-overview={overview || mode === "table"}
          data-booking={mode === "booking"}
          data-archive={mode === "archive" && !overview}
          data-field={browsable}
        />
      )}

      {(navigating || (status === "loading" && !waiting)) && <span role="status" className={styles.routePending}><span className="sr-only">{t("loading")}</span></span>}
      {asking && (
        <p role="status" className="font-meta absolute inset-0 flex items-center justify-center text-xs uppercase tracking-[0.2em] text-fg-subtle">
          {t("loading")}
        </p>
      )}

      {(!studyHeader || fallback) && (
        <header
          onClickCapture={(event) => {
            if (!dirtyRef.current || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            const link = (event.target as Element).closest("a");
            if (link && link.href !== location.href && !confirmExit()) event.preventDefault();
          }}
          className={`${styles.header} pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between gap-1 px-[var(--edge)] pt-4 sm:gap-4 wide:items-start wide:pt-9 ${fallback ? "z-30 bg-page pb-3" : "z-10"}`}
        >
          <div className="pointer-events-auto flex min-w-0 items-center wide:items-start">
            {(screen.kind !== "title" || missing) && mode !== "detail" && !onSetup && (
              <button
                type="button"
                onClick={back}
                aria-label={t("back")}
                title={t("back")}
                className="-ml-3 inline-flex h-11 w-11 shrink-0 items-center justify-center text-xl transition hover:text-accent-text wide:mr-3"
              >
                <span aria-hidden="true">←</span>
              </button>
            )}
            <Link href={screenPath({ kind: "title" })} scroll={false} className="flex min-h-11 min-w-0 shrink-0 flex-col justify-center whitespace-nowrap leading-none">
              <span className="block text-xl font-extrabold uppercase tracking-[-0.02em] max-[379px]:text-lg max-[359px]:text-[0.875rem] wide:text-4xl">{t("brandTop")}</span>
              <span className="mt-1 block text-[0.5625rem] font-semibold uppercase tracking-[0.08em] text-fg-muted max-[415px]:sr-only wide:text-xs">{t("brandMiddle")}</span>
            </Link>
            <nav aria-label={t("crumbLabel")} className="ml-8 hidden min-w-0 pt-1.5 wide:block">
              <ol className="font-meta flex items-center gap-x-2 text-[0.625rem] uppercase tracking-[0.14em] text-fg-subtle">
                {crumbs.map((crumb, i) => (
                  <li key={`${crumb.label}-${i}`} className="flex min-w-0 items-center gap-2">
                    {i > 0 && <span aria-hidden="true">/</span>}
                    {crumb.href ? (
                      <Link href={crumb.href} title={crumb.label} scroll={false} className="truncate leading-8 hover:text-fg">{crumb.label}</Link>
                    ) : (
                      <span aria-current="page" title={crumb.label} className="truncate leading-8 text-fg">{crumb.label}</span>
                    )}
                  </li>
                ))}
              </ol>
            </nav>
          </div>
          <nav aria-label={t("headerControls")} className="pointer-events-auto flex shrink-0 items-center justify-end gap-1 max-[379px]:gap-0 lg:gap-3">
            {canIndex && (
              <button
                type="button"
                onClick={(event) => { event.currentTarget.focus({ preventScroll: true }); setIndexOpen(true); }}
                className="inline-flex min-h-11 min-w-11 items-center justify-center gap-2 px-2 text-xs font-semibold uppercase tracking-[0.1em] transition hover:text-accent-text max-sm:px-0"
              >
                <svg aria-hidden="true" viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6">
                  <circle cx="9.5" cy="6.5" r="4.5" />
                  <path d="m6.2 9.8-4.7 4.7" />
                </svg>
                <span className="max-lg:sr-only">{t("index")}</span>
                <kbd className="font-meta hidden border border-border-strong px-1 text-[0.625rem] font-normal lg:inline">/</kbd>
              </button>
            )}
            {(viewer || screen.kind !== "login") && (
              <Link
                href={screenPath(viewer ? { kind: "studio", username: viewer.username, page: "home" } : { kind: "login" })}
                scroll={false}
                aria-label={viewer ? t("signedInAs", { name: viewer.name }) : t("headerSignIn")}
                title={viewer?.name ?? t("headerSignIn")}
                className="relative inline-flex min-h-11 min-w-11 max-w-40 items-center justify-center gap-2 px-2 text-xs font-semibold uppercase tracking-[0.1em] transition hover:text-accent-text max-md:px-0 wide:max-w-60"
              >
                <svg aria-hidden="true" viewBox="0 0 16 16" className="h-[18px] w-[18px] shrink-0 md:hidden" fill="none" stroke="currentColor" strokeWidth="1.5">
                  <circle cx="8" cy="5.5" r="3" />
                  <path d="M2.5 14.5c.8-3 2.9-4.5 5.5-4.5s4.7 1.5 5.5 4.5" />
                </svg>
                {viewer && <i aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-success max-md:absolute max-md:right-2.5 max-md:top-3" />}
                <span className="truncate max-md:sr-only">{viewer?.name ?? t("headerSignIn")}</span>
              </Link>
            )}
            <SiteModeSwitch current="3d" compact caption={styles.switchCaption} beforeLeave={confirmExit} />
            <span className="contents max-sm:hidden">
              <LanguageSwitcher compact />
              <ThemeToggle label={tc("toggleTheme")} compact onThemeChange={setTheme} />
            </span>
            {screen.kind !== "settings" && (
              <Link
                href={screenPath({ kind: "settings" })}
                scroll={false}
                aria-label={t("menuSettings")}
                title={t("menuSettings")}
                className="inline-flex min-h-11 min-w-11 items-center justify-center transition hover:text-accent-text sm:hidden"
              >
                <svg aria-hidden="true" viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                  <path d="M3 5.5h8M15 5.5h2M3 14.5h2M9 14.5h8" />
                  <circle cx="13" cy="5.5" r="2" />
                  <circle cx="7" cy="14.5" r="2" />
                </svg>
              </Link>
            )}
          </nav>
        </header>
      )}

      {/* One boundary stays mounted while the panels change. A separate
          fallback per lazy panel briefly replaces even a warm screen with
          a loading label on the first visit. */}
      <Suspense fallback={<LoadingPanel />}>
      <div inert={fallback} className="contents">
      {/* ----------------------------------------------------- menu screens -- */}
      {(missing || emptyArchive) && !asking && (
        <main id="main-content" tabIndex={-1} className={`${styles.menuPanel} outline-none`}>
          <p className={metaLabel}>{t("archiveLabel")}</p>
          <h1 className="mt-3 text-4xl font-extrabold uppercase tracking-[-0.03em] wide:text-6xl">{t(emptyArchive ? "empty" : "notFoundTitle")}</h1>
          <p className="mt-3 max-w-md text-sm text-fg-muted">{t(emptyArchive ? "emptyHint" : "notFoundHint")}</p>
          <GameMenu
            label={t(emptyArchive ? "empty" : "notFoundTitle")}
            className="mt-8"
            focus={0}
            onFocus={() => undefined}
            items={[{ key: "menu", label: t("notFoundBack"), run: () => go({ kind: "title" }) }]}
          />
        </main>
      )}

      {!missing && screen.kind === "settings" && (
        <main id="main-content" tabIndex={-1} className={`${styles.menuPanel} outline-none`}>
          <p className={metaLabel}>
            {t("archiveLabel")} <span aria-hidden="true" className="mx-2">／</span> {t("menuSettings")}
          </p>
          <h1 className="relative mt-3 text-[2.5rem] font-extrabold uppercase leading-[0.95] tracking-[-0.04em] wide:text-[4.5rem]">
            {t("settingsTitle")}
            <EditTextButton keys={["album3d.settingsTitle"]} shown={t("settingsTitle")} className={editHeading} />
          </h1>
          <div aria-hidden="true" className={styles.calloutRule} />
          <GameMenu label={t("settingsTitle")} items={settings} focus={menuFocus} onFocus={setMenuFocus} className="mt-8 wide:mt-12" />
        </main>
      )}

      {mode === "table" && here && file && "slug" in screen && (
        <PhotoScreens
          mode="table"
          file={file}
          owner={here.name}
          username={here.username}
          album={albumHere}
          savedPrint={savedPrint}
          gridCols={gridCols}
          setGridCols={setGridCols}
          onFocus={(index) => onPrint(index, false)}
          onOpen={(index) => onPrint(index, true)}
          onBack={back}
          classicHref={classicTwin(pathname)}
        />
      )}

      {mode === "photo" && !albumHere && <LoadingPanel />}
      {mode === "photo" && here && file && albumHere && photoIndex >= 0 && (
        <PhotoScreens
          mode="photo"
          file={file}
          owner={here.name}
          album={albumHere}
          index={photoIndex}
          owned={viewer?.username === here.username}
          onStep={stepPhoto}
          onBack={back}
          printUp={printUp || status !== "ready"}
        />
      )}

      {!missing && screen.kind === "title" && (
        <main id="main-content" tabIndex={-1} className={`${styles.menuPanel} ${styles.home} outline-none`}>
          <p className={metaLabel}>
            {t("archiveLabel")} <span aria-hidden="true" className="mx-2">／</span> {t("menuLabel")}
          </p>
          <h1 className="relative mt-3 text-[2.5rem] font-extrabold uppercase leading-[0.95] tracking-[-0.04em] wide:text-[4.5rem]">
            {t("menuTitle")}
            <EditTextButton keys={["album3d.menuTitle"]} shown={t("menuTitle")} className={editHeading} />
          </h1>
          <div aria-hidden="true" className={styles.calloutRule} />
          <GameMenu label={t("menuLabel")} items={titleMenu} focus={menuFocus} onFocus={setMenuFocus} className="mt-6 wide:mt-8" />
        </main>
      )}

      {/* Visible links to the same recent albums the 3D field raises. */}
      {home && featuredFile && (
        <section aria-labelledby="album3d-recent" className={styles.recent}
          onPointerLeave={() => setPreview(-1)}
          onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setPreview(-1); }}
        >
          <div className="flex items-baseline gap-3">
            <h2 id="album3d-recent" className={metaLabel}>{t("recentlyUpdated")}</h2>
            <span aria-hidden="true" className="min-w-0 flex-1 truncate text-right text-xs font-semibold">{featuredFile.title} · {columns[featuredFile.column].name}</span>
          </div>
          <ol className="mt-2 flex gap-1.5 overflow-x-auto overscroll-contain">
            {featured.map((index) => {
              const album = files[index];
              const thumb = album.prints[0]?.thumb;
              const owner = columns[album.column];
              return (
                <li key={album.id}>
                  <Link
                    href={screenPath({ kind: "album", username: owner.username, slug: album.slug, study: false })}
                    scroll={false}
                    prefetch={false}
                    onPointerEnter={() => { setPreview(index); void loadBrowser(); }}
                    onFocus={() => setPreview(index)}
                    aria-label={`${album.title} · ${owner.name}`}
                    title={`${album.title} · ${owner.name}`}
                    className="group relative block h-full overflow-hidden bg-control focus-visible:-outline-offset-2"
                  >
                    {thumb && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        ref={(image) => {
                          if (image) previews.set(thumb, image);
                          else previews.delete(thumb);
                        }}
                        src={thumb}
                        alt=""
                        decoding="async"
                        className="h-full w-full object-cover transition-transform duration-200 motion-safe:group-hover:scale-105"
                      />
                    )}
                    {album === featuredFile && <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-1 bg-accent" />}
                  </Link>
                </li>
              );
            })}
          </ol>
        </section>
      )}

      {!missing && !emptyArchive && screen.kind === "photographers" && (
        <main id="main-content" tabIndex={-1} className={`${styles.menuPanel} outline-none`}>
          <p className={metaLabel}>
            {t("photographerCount", { current: pad(menuFocus + 1), total: pad(columns.length) })}
          </p>
          <h1 className="relative mt-3 text-[2.25rem] font-extrabold uppercase leading-[0.95] tracking-[-0.04em] wide:text-[3.75rem]">
            {t("rosterTitle")}
            <EditTextButton keys={["album3d.rosterTitle"]} shown={t("rosterTitle")} className={editHeading} />
          </h1>
          <div aria-hidden="true" className={styles.calloutRule} />
          <div className={`${styles.roster} mt-8 wide:mt-10`}>
            <GameMenu label={t("rosterTitle")} items={rosterMenu} focus={menuFocus} onFocus={focusPhotographer} />
          </div>
        </main>
      )}

      {/* One's own archive page: the albums as cards, and the overview's panel from the page. */}
      {ownArchive && here && (
        <ArchiveShelf engine={stage.engine} files={files} indexes={here.fileIndexes} selected={selected} onSelect={setSelected} onOpen={openDetail} />
      )}
      {!missing && !ownArchive && screen.kind === "photographer" && here && (
        <main id="main-content" tabIndex={-1} className={`${styles.menuPanel} outline-none`}>
          {visitorPreview && viewer?.username === here.username && (
            <button
              type="button"
              onClick={() => setVisitorPreview(false)}
              className="mb-3 inline-flex min-h-9 items-center gap-2 border border-accent bg-accent-surface px-3 text-xs font-semibold uppercase tracking-[0.1em] text-fg transition hover:border-fg"
            >
              <span aria-hidden="true">←</span> {t("overviewBackOwner")}
            </button>
          )}
          <div className="flex items-center gap-3">
            <p className={metaLabel}>
              {t("photographerCount", { current: pad(columnIndex + 1), total: pad(columns.length) })}
            </p>
            {columns.length > 1 && (
              <span className="flex">
                <button type="button" onClick={() => switchPhotographer(-1)} aria-label={t("prevColumn")} className={square}>←</button>
                <button type="button" onClick={() => switchPhotographer(1)} aria-label={t("nextColumn")} className={square}>→</button>
              </span>
            )}
          </div>
          <h1 className="mt-1 text-[2.5rem] font-extrabold uppercase leading-[0.95] tracking-[-0.04em] [overflow-wrap:anywhere] wide:text-[4.5rem]">
            {here.name}
          </h1>
          <p className="font-meta mt-3 text-xs tracking-[0.1em] text-fg-subtle">@{here.username}</p>
          <div aria-hidden="true" className={styles.calloutRule} />
          <dl className="mt-6 flex gap-12">
            {[
              [t("statAlbums"), here.albumCount],
              [t("statPhotos"), here.photoCount]
            ].map(([label, value]) => (
              <div key={String(label)}>
                <dt className={metaLabel}>{label}</dt>
                <dd className="mt-1 text-[2.125rem] leading-none wide:text-[3rem]">
                  <Rolling value={pad(Number(value))} />
                  <span className="sr-only">{value}</span>
                </dd>
              </div>
            ))}
          </dl>
          <GameMenu label={here.name} items={photographerMenu} focus={menuFocus} onFocus={setMenuFocus} className="mt-8" />
        </main>
      )}

      {overview && (
        <Hints
          className={styles.menuHint}
          parts={[
            ...(screen.kind === "photographer" && !missing ? [`${key("sides")} ${t(ownArchive ? "hintAlbum" : "hintPhotographer")}`] : []),
            ...(screen.kind === "settings" ? [`${key("sides")} ${t("hintChange")}`] : []),
            `${key("move")} ${t("hintSelect")}`,
            `${key("confirm")} ${t("hintConfirm")}`,
            ...(screen.kind !== "title" || missing ? [`${key("back")} ${t("hintBack")}`] : [])
          ]}
        />
      )}

      {(mode === "table" || mode === "photo") && !touch && (
        <Hints
          className={styles.menuHint}
          parts={
            mode === "table"
              ? [`← → ↑ ↓ ${t("hintPrint")}`, `${key("confirm")} ${t("hintOpen")}`, `${key("back")} ${t("hintBack")}`]
              : [`${key("sides")} ${t("hintPhoto")}`, `${key("back")} ${t("hintTable")}`]
          }
        />
      )}

      <p aria-live="polite" aria-atomic="true" className="sr-only">
        {mode === "archive" && !overview && file && column
          ? t("announce", { title: file.title, owner: column.name, current: slot + 1, total: column.fileIndexes.length })
          : ""}
      </p>

      {mode === "archive" && !overview && file && column && (
        <AlbumList columns={columns} files={files} selected={selected} lane={lane} step={step} choose={choose} openDetail={openDetail} />
      )}
      {mode === "detail" && file && column && (
        <AlbumDetail columns={columns} files={files} selected={selected} openTable={openTable} flat={flat} />
      )}

      {mode === "study" && file && column && (
        <StudyScreen
          file={file}
          owner={column.name}
          exploded={exploded}
          touch={touch}
          focus={studyFocus}
          photoHref={(photoId) => screenPath({ kind: "photo", username: column.username, slug: file.slug, photoId })}
          shareUrl={(photoId) => `${window.location.origin}/${locale}${screenPath({ kind: "photo", username: column.username, slug: file.slug, photoId })}`}
          onFocus={setStudyFocus}
          onBack={back}
          onExplode={setExploded}
          onReset={() => engineRef.current?.resetView()}
        />
      )}

      {mode !== "study" && (
        <footer className={`${styles.footer} ${mode === "detail" ? "hidden wide:flex" : "flex"} pointer-events-none items-center justify-between gap-3 font-meta text-[0.5rem] uppercase tracking-[0.12em] text-fg-subtle wide:text-[0.625rem]`}>
          <span className="flex items-center gap-2">
            <i aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-success" />
            {t("connected")}
            {process.env.NEXT_PUBLIC_SITE_VERSION && (
              <span className="ml-2 normal-case">{process.env.NEXT_PUBLIC_SITE_VERSION}</span>
            )}
          </span>
        </footer>
      )}

      {offer && (
        <div
          role="status"
          onPointerEnter={() => setOfferHeld(true)}
          onPointerLeave={() => setOfferHeld(false)}
          onFocus={() => setOfferHeld(true)}
          onBlur={() => setOfferHeld(false)}
          className="absolute bottom-24 left-1/2 z-30 flex max-sm:bottom-auto max-sm:top-[5.5rem] w-max max-w-[calc(100%-2rem)] -translate-x-1/2 flex-wrap items-center gap-x-3 gap-y-2 border border-border-strong bg-page/95 px-4 py-3 text-sm"
        >
          <span className="basis-full sm:basis-auto">{t(offer === "classic" ? "slowNotice" : "slowMotionNotice")}</span>
          <button
            type="button"
            onClick={() => (offer === "classic" ? leaveFor("classic", classicTwin(pathname)) : setMotionTo("reduced"))}
            className="inline-flex min-h-11 items-center bg-fg px-4 font-semibold text-page transition hover:bg-accent-text"
          >
            {t(offer === "classic" ? "unsupportedClassic" : "reduceMotion")}
          </button>
          <button
            type="button"
            onClick={() => setOffer(null)}
            className="inline-flex min-h-11 items-center border border-border-strong px-4 text-fg-muted transition hover:border-fg hover:text-fg"
          >
            {t(offer === "classic" ? "slowKeep" : "keepFullMotion")}
          </button>
        </div>
      )}
      </div>
      </Suspense>

      {fallback && (
        <div className="absolute inset-0 z-20 overflow-y-auto bg-page px-4 pb-10 pt-32 sm:px-8">
          <div className="mx-auto max-w-xl">
            <h2 className="text-xl font-bold">{t(status === "lost" ? "lostTitle" : "unsupportedTitle")}</h2>
            <p className="mt-1 text-sm text-fg-muted">{t(creator ? "creatorFallbackHint" : "unsupportedHint")}</p>
            <button
              type="button"
              onClick={() => leaveFor("classic", classicTwin(pathname))}
              className="mt-4 inline-flex min-h-11 items-center bg-fg px-5 text-sm font-semibold uppercase tracking-[0.08em] text-page"
            >
              {t(creator ? "creatorEditClassic" : "unsupportedClassic")}
            </button>
          </div>
        </div>
      )}

      <div inert={fallback} className="contents">
      {(indexOpen || indexUsed) && (
        <ArchiveIndex
          open={indexOpen}
          onClose={() => setIndexOpen(false)}
          files={files}
          columns={columns}
          onOpen={(index) => {
            setIndexOpen(false);
            openDetail(index);
          }}
        />
      )}
      {children}
      </div>
      </EditTextProvider>
    </div>
    </FieldContext.Provider>
    </StageContext.Provider>
    </AlbumPhotosContext.Provider>
  );
}
