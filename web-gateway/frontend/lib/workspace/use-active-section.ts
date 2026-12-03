import { useCallback, useEffect, useRef, useState } from "react";
import { SETTINGS_SECTIONS, sectionElementId, type SectionId } from "@/lib/workspace/draft-wizard";

/** How far below the top of the window a section counts as the one being read. */
const READING_LINE = 140;
/** After a section was chosen, how long scrolling to it does not change the choice. */
const SETTLE_MS = 700;

/**
 * Which section of the settings page is being read (scroll-spy): the last whose top has passed the
 * reading line, the last section once the page is scrolled to its end. `choose` sets it at once (a
 * click on the navigation) and holds it while the scroll that follows runs. `enabled` false (the
 * Changes tab is showing) stops listening. Starts at `initial`; nothing is measured before the first
 * scroll.
 */
export function useActiveSection(initial: SectionId, enabled: boolean): [SectionId, (id: SectionId) => void] {
  const [active, setActive] = useState<SectionId>(initial);
  const heldUntil = useRef(0);

  const choose = useCallback((id: SectionId) => {
    heldUntil.current = Date.now() + SETTLE_MS;
    setActive(id);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      if (Date.now() < heldUntil.current) return;
      const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      let current: SectionId = SETTINGS_SECTIONS[0].id;
      for (const section of SETTINGS_SECTIONS) {
        const top = document.getElementById(sectionElementId(section.id))?.getBoundingClientRect().top;
        if (top !== undefined && top <= READING_LINE) current = section.id;
      }
      setActive(atEnd && window.scrollY > 0 ? SETTINGS_SECTIONS[SETTINGS_SECTIONS.length - 1].id : current);
    };
    const onScroll = () => {
      if (frame === 0) frame = window.requestAnimationFrame(measure);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame !== 0) window.cancelAnimationFrame(frame);
    };
  }, [enabled]);

  return [active, choose];
}
