"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { BookingFormState } from "@/app/[locale]/(public)/book/actions";

/** Same selection limit and step behavior for both booking interfaces. */
export const CART_LIMIT = 20;
type Step = "slots" | "review";

export function useBookingStep(count: number, pending: boolean, result: BookingFormState) {
  const [requested, request] = useState<Step>("slots");
  const step = count ? requested : "slots";
  const section = result.bookings?.length ? "complete" : step;
  const previous = useRef(section);

  const setStep = useCallback((next: Step) => {
    if (!pending && (next === "slots" || count)) request(next);
  }, [count, pending]);

  useLayoutEffect(() => {
    // After removing the last choice, the next pick must stay on the schedule.
    if (!count && requested === "review") request("slots");
    if (section === previous.current) return;
    previous.current = section;
    const heading = document.querySelector<HTMLElement>(`[data-booking-step="${section}"]`);
    if (!heading) return;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: "start", behavior: "instant" });
  }, [count, requested, section]);

  useLayoutEffect(() => {
    if (!result.error) return;
    const alert = document.querySelector<HTMLElement>("[data-booking-alert]");
    alert?.focus({ preventScroll: true });
    alert?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [result]);

  return { step, setStep };
}
