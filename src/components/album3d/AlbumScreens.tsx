"use client";

import { useContext, useLayoutEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { StageContext } from "./StageContext";
import { Roll, Rolling, pad } from "./hud";
import type { ArchiveColumn, ArchiveFile } from "./types";
import type { EngineMove } from "./engine";
import styles from "./ArchiveSite.module.css";

const metaLabel = "font-meta text-[0.625rem] uppercase tracking-[0.16em] text-fg-subtle";

interface Selection {
  columns: ArchiveColumn[];
  files: ArchiveFile[];
  selected: number;
}

function current({ columns, files, selected }: Selection) {
  const file = files[selected];
  const column = columns[file.column];
  const slot = Math.max(0, column.fileIndexes.indexOf(selected));
  const altTitle = file.altTitle !== file.title ? file.altTitle : "";
  return { file, column, slot, altTitle };
}

export function AlbumList({
  columns, files, selected, lane, choose, step, openDetail
}: Selection & {
  lane: number;
  choose: (index: number) => void;
  step: (axis: EngineMove["axis"], direction: EngineMove["direction"]) => void;
  openDetail: (index: number) => void;
}) {
  const t = useTranslations("album3d");
  const { touch } = useContext(StageContext)!;
  const { file, column, slot, altTitle } = current({ columns, files, selected });
  const start = Math.max(0, Math.min(slot - 3, column.fileIndexes.length - 7));
  const square = "grid h-11 w-11 shrink-0 place-items-center text-2xl transition hover:bg-accent-surface";
  const active = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    active.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [selected]);

  return (
    <main id="main-content" tabIndex={-1} className="outline-none">
      <section aria-labelledby="album3d-list-title" className={styles.albumList}>
        <div className="flex items-center gap-3">
          <p className={metaLabel}>
            {t("photographerCount", { current: pad(file.column + 1), total: pad(columns.length) })}
          </p>
          {columns.length > 1 && lane < 0 && (
            <span className="flex">
              <button type="button" onClick={() => step("column", -1)} aria-label={t("prevColumn")} className={square}>←</button>
              <button type="button" onClick={() => step("column", 1)} aria-label={t("nextColumn")} className={square}>→</button>
            </span>
          )}
        </div>
        <h1 id="album3d-list-title" className="mt-1 text-[2.25rem] font-extrabold uppercase leading-[0.95] tracking-[-0.04em] [overflow-wrap:anywhere]">
          {column.name}
        </h1>
        <div aria-hidden="true" className={styles.calloutRule} />
        <ol className="mt-6 grid gap-2">
          {column.fileIndexes.map((index) => {
            const album = files[index];
            if (!album) return null;
            return (
              <li key={album.id}>
                <button
                  type="button"
                  ref={index === selected ? active : undefined}
                  onClick={() => openDetail(index)}
                  aria-current={index === selected ? "true" : undefined}
                  className="flex min-h-[4.5rem] w-full items-center gap-4 border-l-2 border-transparent py-2 pl-3 text-left transition hover:bg-accent-surface aria-[current]:border-fg aria-[current]:bg-fg/5"
                >
                  <span className="h-14 w-14 shrink-0 overflow-hidden bg-control">
                    {album.prints[0] && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={album.prints[0].thumb} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={`font-bold uppercase leading-tight [overflow-wrap:anywhere] ${index === selected ? "" : "line-clamp-2"}`}>{album.title}</span>
                    <span className="font-meta mt-1 block text-[0.625rem] uppercase tracking-[0.1em] text-fg-muted">
                      {[album.dateLabel || t("noDate"), t("photos", { count: album.photoCount })].join(" · ")}
                    </span>
                  </span>
                  <span aria-hidden="true" className="text-xl">→</span>
                </button>
              </li>
            );
          })}
        </ol>
      </section>

      <section aria-labelledby="album3d-title" className={styles.callout}>
        <p className="font-meta text-[0.5625rem] uppercase tracking-[0.1em] text-fg-subtle sm:text-xs">
          {t("archiveLabel")} <span aria-hidden="true" className="mx-1 sm:mx-3">／</span> {column.name}
        </p>
        <h1 id="album3d-title" className="mt-3 text-xl font-bold tracking-[0.01em] sm:mt-5 wide:text-[1.75rem]">
          <button
            type="button"
            onClick={() => openDetail(selected)}
            title={file.title}
            className="group flex min-h-11 w-full items-center gap-2 text-left"
          >
            <Roll value={file.title} className="min-w-0" layer="line-clamp-2 uppercase leading-tight [overflow-wrap:anywhere]" />
            <span aria-hidden="true" className="ml-auto text-xl transition motion-safe:group-hover:-translate-y-0.5 motion-safe:group-hover:translate-x-0.5 wide:ml-12 wide:opacity-0 wide:group-hover:opacity-100">↗</span>
          </button>
        </h1>
        <div aria-hidden="true" className={styles.calloutRule} />
        <div className={styles.calloutBody}>
          <div className="mt-3 flex items-baseline justify-between gap-5 wide:mt-5">
            <p className="min-w-0 text-sm text-fg-muted sm:text-base">{altTitle}</p>
            <p className="font-meta shrink-0 text-[0.625rem] uppercase tracking-[0.1em] text-fg-subtle">
              {file.dateLabel || t("noDate")}
            </p>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-x-10 wide:mt-12">
            <button
              type="button"
              onClick={() => openDetail(selected)}
              className="group inline-flex min-h-11 items-center gap-12 text-sm font-medium uppercase tracking-[0.07em] wide:gap-16"
            >
              {t("openFile")}
              <span aria-hidden="true" className="text-2xl transition-transform motion-safe:group-hover:translate-x-2 motion-reduce:transition-none">→</span>
            </button>
          </div>
        </div>
      </section>

      <div className={styles.counter}>
        <p className={metaLabel}>{t("select")}</p>
        <p className="mt-1 flex items-baseline gap-3 font-normal wide:mt-4 wide:gap-5">
          <span className="text-[2.125rem] leading-none wide:text-[3.625rem]">
            <Rolling value={pad(slot + 1)} />
          </span>
          <span aria-hidden="true" className="text-xl font-light text-fg-subtle wide:text-[2rem]">/</span>
          <span className="text-sm text-fg-muted wide:text-[1.375rem]">{pad(column.fileIndexes.length)}</span>
        </p>
      </div>

      <div className={`${styles.fileNav} flex items-center gap-1.5 wide:gap-4`}>
        <button type="button" onClick={() => step("file", -1)} aria-label={t("prevFile")} className={square}>↑</button>
        <ol className="flex h-11 items-center">
          {column.fileIndexes.slice(start, start + 7).map((index) => (
            <li key={index}>
              <button
                type="button"
                onClick={() => choose(index)}
                aria-label={files[index]?.title ?? ""}
                aria-current={index === selected ? "true" : undefined}
                className="group relative block h-11 w-7"
              >
                <span
                  aria-hidden="true"
                  className={`absolute left-1/2 top-1/2 h-8 w-0.5 -translate-x-1/2 -translate-y-1/2 transition-[scale,background-color] duration-180 ${
                    index === selected ? "bg-fg" : "scale-y-[0.375] bg-fg/35 motion-safe:group-hover:scale-y-75 group-hover:bg-accent"
                  }`}
                />
              </button>
            </li>
          ))}
        </ol>
        <button type="button" onClick={() => step("file", 1)} aria-label={t("nextFile")} className={square}>↓</button>
      </div>

      {columns.length > 1 && lane < 0 && (
        <div className={`${styles.columnNav} flex items-center gap-2 wide:gap-6`}>
          <button type="button" onClick={() => step("column", -1)} aria-label={t("prevColumn")} className={square}>←</button>
          <div className="grid min-w-[6.25rem] gap-1 wide:min-w-36 wide:gap-2">
            <span className="font-meta text-[0.5rem] uppercase tracking-[0.12em] text-fg-subtle wide:text-[0.625rem]">
              {t("photographerCount", { current: pad(file.column + 1), total: pad(columns.length) })}
            </span>
            <strong className="max-w-40 truncate text-[0.8125rem] font-normal wide:text-[0.9375rem]">{column.name}</strong>
          </div>
          <button type="button" onClick={() => step("column", 1)} aria-label={t("nextColumn")} className={square}>→</button>
        </div>
      )}

      <p className={`${styles.hint} font-meta text-[0.625rem] uppercase tracking-[0.08em] text-fg-subtle`}>
        {touch ? (
          t("hintTouch")
        ) : (
          <>
            {lane < 0 && (
              <>
                ← → {t("hintPhotographer")} <span aria-hidden="true" className="mx-3">／</span>{" "}
              </>
            )}
            ↑ ↓ {t("hintAlbum")}
            <span aria-hidden="true" className="mx-3">／</span> ENTER {t("hintOpen")}
            <span aria-hidden="true" className="mx-3">／</span> ESC {t("hintBack")}
          </>
        )}
      </p>
    </main>
  );
}

export function AlbumDetail({
  columns, files, selected, openTable, flat
}: Selection & {
  openTable: (username: string, slug: string) => void;
  flat: boolean;
}) {
  const t = useTranslations("album3d");
  const { key, back, path: screenPath } = useContext(StageContext)!;
  const { file, column, slot, altTitle } = current({ columns, files, selected });
  const studyPath = screenPath({ kind: "album", username: column.username, slug: file.slug, study: true });

  return (
    <main id="main-content" tabIndex={-1} className="outline-none">
      <button
        type="button"
        onClick={back}
        className={`${styles.back} z-10 flex min-h-11 items-center gap-2 px-2 text-2xl transition hover:text-accent-text wide:gap-5 wide:px-0`}
      >
        <span aria-hidden="true">←</span>
        <span className="text-[0.625rem] uppercase tracking-[0.1em] wide:text-xs">{t("back")}</span>
        <kbd className="font-meta ml-4 hidden border border-border-strong p-1 text-[0.625rem] text-fg-subtle wide:inline">ESC</kbd>
      </button>

      <div className={`${styles.caption} flex items-center justify-between gap-3 wide:block`}>
        <div>
          <p title={file.title} className="line-clamp-2 text-[0.9375rem] leading-tight tracking-[-0.03em] [overflow-wrap:anywhere] sm:text-xl wide:max-w-[18rem] wide:text-[2.3rem]">{file.title}</p>
          <p className="font-meta mt-1 hidden text-[0.5rem] uppercase tracking-[0.18em] text-fg-subtle sm:block wide:mt-2 wide:text-[0.625rem]">
            {t("archiveLabel")}
          </p>
          <p className="font-meta mt-8 hidden text-[0.625rem] uppercase tracking-[0.1em] text-fg-subtle wide:block">
            {t("dragToInspect")} <span aria-hidden="true" className="ml-4 text-lg">↔</span>
          </p>
        </div>
        <Link
          href={studyPath}
          scroll={false}
          className="inline-flex min-h-11 items-center gap-4 border-fg-subtle text-sm tracking-[0.02em] transition hover:border-accent hover:text-accent-text wide:mt-6 wide:border-b wide:pb-1"
        >
          {t("view360")} <span aria-hidden="true" className="text-xl">↗</span>
        </Link>
      </div>

      <article aria-labelledby="album3d-detail-title" className={styles.document}>
        <p className="flex items-center justify-between font-meta text-[0.6875rem] uppercase tracking-[0.14em]">
          <span>{t("archiveLabel")}</span>
          <span className="max-w-1/2 truncate text-[0.5625rem] text-fg-subtle">{column.name}</span>
        </p>
        <h1 id="album3d-detail-title" className="mb-2 mt-3 text-[1.6875rem] font-bold leading-[1.12] tracking-[-0.03em] [overflow-wrap:anywhere] wide:mb-3 wide:mt-7 wide:text-[2.5rem]">
          {file.title}
        </h1>
        {altTitle && <p className="text-lg wide:text-[1.4375rem]">{altTitle}</p>}
        <div aria-hidden="true" className="mt-5 h-0.5 bg-fg wide:mt-7" />
        <dl className="my-6 grid grid-cols-2 gap-x-5 gap-y-5 [overflow-wrap:anywhere] wide:my-7 wide:gap-x-10">
          {[
            [t("metaPhotographer"), column.name],
            [t("metaDate"), file.dateLabel || t("noDate")],
            [t("metaLocation"), file.location || t("notRecorded")],
            [t("metaPrints"), t("photos", { count: file.photoCount })]
          ].map(([label, value]) => (
            <div key={label}>
              <dt className="font-meta text-[0.5625rem] uppercase tracking-[0.08em] text-fg-subtle">{label}</dt>
              <dd className="mt-2 text-sm">{value}</dd>
            </div>
          ))}
        </dl>
        {file.prints.length > 0 && (
          <>
            <p className={metaLabel}>{t("contactSheet")}</p>
            <ul className="mt-3 grid grid-cols-6 gap-1.5">
              {file.prints.slice(0, 6).map((print, i) => (
                <li key={print.thumb + i} className="aspect-square overflow-hidden bg-control">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={print.thumb} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />
                </li>
              ))}
            </ul>
          </>
        )}
        <div className="mt-7 grid gap-2">
          <Link
            href={screenPath({ kind: "table", username: column.username, slug: file.slug })}
            scroll={false}
            onClick={(e) => {
              if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              openTable(column.username, file.slug);
            }}
            className="inline-flex min-h-12 items-center justify-between gap-4 bg-fg px-5 text-sm font-semibold uppercase tracking-[0.08em] text-page transition hover:bg-accent-text"
          >
            {t("openLightTable")}
            <span className="flex items-center gap-3">
              <kbd className="font-meta hidden border border-page/40 px-1 text-[0.625rem] font-normal wide:inline">{key("confirm")}</kbd>
              <span aria-hidden="true" className="text-lg">→</span>
            </span>
          </Link>
          {!flat && <Link
            href={studyPath}
            scroll={false}
            className={`${styles.phoneOnly} min-h-12 items-center justify-between gap-4 border border-border-strong px-5 text-sm font-semibold uppercase tracking-[0.08em] transition hover:border-fg`}
          >
            {t("view360")} <span aria-hidden="true" className="text-lg">↗</span>
          </Link>}
        </div>
        <p className="font-meta mt-5 flex justify-between text-[0.625rem] uppercase tracking-[0.1em] text-fg-subtle">
          <span>{t("photographerCount", { current: pad(file.column + 1), total: pad(columns.length) })}</span>
          <span>
            {pad(slot + 1, 3)} / {pad(column.fileIndexes.length, 3)}
          </span>
        </p>
      </article>
    </main>
  );
}
