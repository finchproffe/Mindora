import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { IconChevronLeft, IconChevronRight, IconLaser, IconMaximize, IconX } from "./icons";

/**
 * Full-screen presentation. Each slide is a frame rendered to SVG, so only the
 * frame's content is shown — exactly like a slide deck. Includes a laser
 * pointer (L) and keyboard navigation (arrows, space, PageUp/PageDown, Home/End).
 */
export function Presentation({
  count,
  startIndex,
  renderSlide,
  titles,
  dark,
  onExit,
}: {
  count: number;
  startIndex: number;
  renderSlide: (index: number) => Promise<string>;
  titles: string[];
  dark: boolean;
  onExit: (lastIndex: number) => void;
}) {
  const t = useT();
  const [index, setIndex] = useState(Math.min(startIndex, count - 1));
  const [urls, setUrls] = useState<Record<number, string>>({});
  const [laser, setLaser] = useState(false);
  const [idle, setIdle] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const trail = useRef<{ x: number; y: number; t: number }[]>([]);
  const drawing = useRef(false);
  const urlsRef = useRef(urls);
  urlsRef.current = urls;

  // render current slide first, then neighbours, then the rest
  useEffect(() => {
    let alive = true;
    const order = [index, index + 1, index - 1, ...Array.from({ length: count }, (_, i) => i)].filter(
      (i, pos, arr) => i >= 0 && i < count && arr.indexOf(i) === pos,
    );
    (async () => {
      for (const i of order) {
        if (!alive) return;
        if (urlsRef.current[i]) continue;
        try {
          const svg = await renderSlide(i);
          const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
          if (alive) setUrls((u) => ({ ...u, [i]: url }));
        } catch {
          /* skip broken slide */
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [index, count, renderSlide]);

  useEffect(() => () => Object.values(urlsRef.current).forEach((u) => URL.revokeObjectURL(u)), []);

  const go = useCallback((d: number) => setIndex((i) => Math.max(0, Math.min(count - 1, i + d))), [count]);
  const exit = useCallback(() => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    onExit(index);
  }, [index, onExit]);

  useEffect(() => {
    rootRef.current?.requestFullscreen?.().catch(() => {});
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = e.key;
      let handled = true;
      if (k === "ArrowRight" || k === "ArrowDown" || k === "PageDown" || k === " " || k === "Enter") go(1);
      else if (k === "ArrowLeft" || k === "ArrowUp" || k === "PageUp" || k === "Backspace") go(-1);
      else if (k === "Home") setIndex(0);
      else if (k === "End") setIndex(count - 1);
      else if (k === "Escape") exit();
      else if (k.toLowerCase() === "l" || k.toLowerCase() === "д") setLaser((v) => !v);
      else if (k.toLowerCase() === "f" || k.toLowerCase() === "а") rootRef.current?.requestFullscreen?.().catch(() => {});
      else handled = false;
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [go, exit, count]);

  // hide controls when the mouse is still
  useEffect(() => {
    let timer = window.setTimeout(() => setIdle(true), 2500);
    const onMove = () => {
      setIdle(false);
      clearTimeout(timer);
      timer = window.setTimeout(() => setIdle(true), 2500);
    };
    window.addEventListener("pointermove", onMove);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointermove", onMove);
    };
  }, []);

  // laser pointer trail
  useEffect(() => {
    let raf = 0;
    const draw = () => {
      const c = canvasRef.current;
      if (c) {
        const dpr = window.devicePixelRatio || 1;
        if (c.width !== c.clientWidth * dpr) {
          c.width = c.clientWidth * dpr;
          c.height = c.clientHeight * dpr;
        }
        const ctx = c.getContext("2d")!;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, c.width, c.height);
        const now = performance.now();
        trail.current = trail.current.filter((p) => now - p.t < 900);
        const pts = trail.current;
        for (let i = 1; i < pts.length; i++) {
          const age = (now - pts[i].t) / 900;
          ctx.strokeStyle = `rgba(255, 40, 40, ${1 - age})`;
          ctx.lineWidth = 6 * (1 - age) + 1;
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(pts[i - 1].x, pts[i - 1].y);
          ctx.lineTo(pts[i].x, pts[i].y);
          ctx.stroke();
        }
        const last = pts[pts.length - 1];
        if (last && drawing.current) {
          ctx.fillStyle = "rgba(255, 40, 40, 0.9)";
          ctx.shadowColor = "rgba(255, 0, 0, 0.8)";
          ctx.shadowBlur = 12;
          ctx.beginPath();
          ctx.arc(last.x, last.y, 5, 0, Math.PI * 2);
          ctx.fill();
          ctx.shadowBlur = 0;
        }
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div
      ref={rootRef}
      className={`mdr-present ${dark ? "is-dark" : ""} ${laser ? "is-laser" : ""} ${idle ? "is-idle" : ""}`}
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest(".mdr-present__bar")) return;
        if (laser) {
          drawing.current = true;
          trail.current.push({ x: e.clientX, y: e.clientY, t: performance.now() });
        } else {
          go(e.clientX < window.innerWidth / 3 ? -1 : 1);
        }
      }}
      onPointerMove={(e) => {
        if (laser && drawing.current) trail.current.push({ x: e.clientX, y: e.clientY, t: performance.now() });
      }}
      onPointerUp={() => (drawing.current = false)}
    >
      <div className="mdr-present__stage">
        {urls[index] ? (
          <img key={index} className="mdr-present__slide" src={urls[index]} alt={titles[index] ?? ""} draggable={false} />
        ) : (
          <div className="mdr-present__loading" />
        )}
      </div>
      <canvas ref={canvasRef} className="mdr-present__laser" />
      <div className="mdr-present__bar">
        <button className="mdr-icon-btn" onClick={() => go(-1)} disabled={index === 0} title="←">
          <IconChevronLeft />
        </button>
        <span className="mdr-present__counter">
          {index + 1} / {count}
        </span>
        <button className="mdr-icon-btn" onClick={() => go(1)} disabled={index === count - 1} title="→">
          <IconChevronRight />
        </button>
        <span className="mdr-present__sep" />
        <button className={`mdr-icon-btn ${laser ? "is-active" : ""}`} onClick={() => setLaser(!laser)} title={t("laser")}>
          <IconLaser />
        </button>
        <button className="mdr-icon-btn" onClick={() => rootRef.current?.requestFullscreen?.().catch(() => {})} title="Fullscreen (F)">
          <IconMaximize />
        </button>
        <button className="mdr-icon-btn" onClick={exit} title={`${t("exit")} (Esc)`}>
          <IconX size={20} />
        </button>
      </div>
    </div>
  );
}
