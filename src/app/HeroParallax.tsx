"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * Pointer-reactive wrapper for the homepage hero.
 *
 * Writes eased CSS custom properties only (--mx/--my in -1..1, --px/--py in px);
 * all movement is done in CSS. Does nothing for touch/coarse pointers or when the
 * visitor prefers reduced motion, so the hero renders static by default.
 */
export default function HeroParallax({
  className,
  labelledBy,
  children,
}: {
  className?: string;
  labelledBy?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;

    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)");
    let frame = 0;
    let targetX = 0;
    let targetY = 0;
    let currentX = 0;
    let currentY = 0;

    const render = () => {
      currentX += (targetX - currentX) * 0.12;
      currentY += (targetY - currentY) * 0.12;
      element.style.setProperty("--mx", currentX.toFixed(4));
      element.style.setProperty("--my", currentY.toFixed(4));
      const settled = Math.abs(targetX - currentX) < 0.001 && Math.abs(targetY - currentY) < 0.001;
      frame = settled ? 0 : requestAnimationFrame(render);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(render);
    };

    const onMove = (event: PointerEvent) => {
      if (reduceMotion.matches || !finePointer.matches || event.pointerType !== "mouse") return;
      const bounds = element.getBoundingClientRect();
      const x = (event.clientX - bounds.left) / bounds.width;
      const y = (event.clientY - bounds.top) / bounds.height;
      targetX = Math.max(-1, Math.min(1, x * 2 - 1));
      targetY = Math.max(-1, Math.min(1, y * 2 - 1));
      element.style.setProperty("--px", `${(event.clientX - bounds.left).toFixed(1)}px`);
      element.style.setProperty("--py", `${(event.clientY - bounds.top).toFixed(1)}px`);
      element.dataset.active = "true";
      schedule();
    };
    const onLeave = () => {
      targetX = 0;
      targetY = 0;
      element.dataset.active = "false";
      schedule();
    };
    const onMotionPreference = () => {
      if (reduceMotion.matches) onLeave();
    };

    element.addEventListener("pointermove", onMove);
    element.addEventListener("pointerleave", onLeave);
    reduceMotion.addEventListener("change", onMotionPreference);
    return () => {
      element.removeEventListener("pointermove", onMove);
      element.removeEventListener("pointerleave", onLeave);
      reduceMotion.removeEventListener("change", onMotionPreference);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <section ref={ref} className={className} aria-labelledby={labelledBy} data-active="false">
      {children}
    </section>
  );
}
