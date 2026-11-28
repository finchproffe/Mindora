import { useEffect, useState } from "react";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

/** Re-renders the calling component when the scene changes (throttled). */
export function useSceneTick(api: ExcalidrawImperativeAPI | null, ms = 250, withScroll = false) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!api) return;
    let timer: number | null = null;
    let raf = 0;
    const bump = () => {
      if (ms <= 0) {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => setTick((x) => x + 1));
        return;
      }
      if (timer !== null) return;
      timer = window.setTimeout(() => {
        timer = null;
        setTick((x) => x + 1);
      }, ms);
    };
    const offs = [api.onChange(bump)];
    if (withScroll) offs.push(api.onScrollChange(bump));
    return () => {
      offs.forEach((off) => off());
      if (timer !== null) clearTimeout(timer);
      cancelAnimationFrame(raf);
    };
  }, [api, ms, withScroll]);
  return tick;
}
