/**
 * Hover-revealed photo credit (credited person + subject), shown over a
 * gradient at the bottom of the photo. Always visible on touch screens. The parent
 * tile must set "group" for the hover trigger and "relative overflow-hidden"
 * to anchor and clip this. Renders nothing if there's no credit to show.
 */
export default function PhotoCreditOverlay({ credit }: { credit: string }) {
  if (!credit) return null;

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end bg-linear-to-t from-black/90 via-black/50 to-transparent px-2 pb-1.5 pt-5 opacity-100 transition-opacity duration-150 sm:px-3 sm:pb-2 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-100 [@media(hover:hover)]:group-hover:opacity-100">
      <p className="truncate text-[0.6875rem] font-medium text-white [text-shadow:0_1px_2px_black] sm:text-sm">{credit}</p>
    </div>
  );
}
