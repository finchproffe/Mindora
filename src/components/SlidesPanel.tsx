import { useEffect, useMemo, useState } from "react";
import type { ExcalidrawFrameLikeElement } from "@excalidraw/excalidraw/element/types";
import { useT } from "../i18n";
import { IconPlay, IconPlus } from "./icons";

export function SlidesPanel({
  frames,
  renderThumb,
  version,
  onFocus,
  onReorder,
  onAdd,
  onPresent,
}: {
  frames: ExcalidrawFrameLikeElement[];
  renderThumb: (frame: ExcalidrawFrameLikeElement) => Promise<string>;
  version: string;
  onFocus: (f: ExcalidrawFrameLikeElement) => void;
  onReorder: (ids: string[]) => void;
  onAdd: () => void;
  onPresent: (startIndex: number) => void;
}) {
  const t = useT();
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const timer = setTimeout(async () => {
      const next: Record<string, string> = {};
      for (const f of frames) {
        try {
          next[f.id] = await renderThumb(f);
        } catch {
          next[f.id] = "";
        }
        if (!alive) return;
      }
      setThumbs((old) => {
        Object.values(old).forEach((u) => u && URL.revokeObjectURL(u));
        return next;
      });
    }, 400);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);

  const ids = useMemo(() => frames.map((f) => f.id), [frames]);

  return (
    <div className="mdr-panel">
      <div className="mdr-panel__section">
        <p className="mdr-empty">{t("slidesHint")}</p>
        <div className="mdr-row">
          <button className="mdr-btn mdr-btn--primary" disabled={!frames.length} onClick={() => onPresent(0)}>
            <IconPlay /> {t("startPresentation")}
          </button>
          <button className="mdr-btn" onClick={onAdd}>
            <IconPlus /> {t("addFrame")}
          </button>
        </div>
      </div>
      {frames.length === 0 && <p className="mdr-empty">{t("noSlides")}</p>}
      <ol className="mdr-slides">
        {frames.map((f, i) => (
          <li
            key={f.id}
            draggable
            className={`mdr-slide ${overId === f.id && dragId !== f.id ? "is-over" : ""}`}
            onDragStart={(e) => {
              setDragId(f.id);
              e.dataTransfer.effectAllowed = "move";
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setOverId(f.id);
            }}
            onDragEnd={() => {
              setDragId(null);
              setOverId(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (!dragId || dragId === f.id) return;
              const next = ids.filter((id) => id !== dragId);
              next.splice(next.indexOf(f.id) + (ids.indexOf(dragId) < ids.indexOf(f.id) ? 1 : 0), 0, dragId);
              onReorder(next);
              setDragId(null);
              setOverId(null);
            }}
            onClick={() => onFocus(f)}
            onDoubleClick={() => onPresent(i)}
          >
            <span className="mdr-slide__num">{i + 1}</span>
            <div className="mdr-slide__thumb">{thumbs[f.id] ? <img src={thumbs[f.id]} alt="" draggable={false} /> : null}</div>
            <span className="mdr-slide__name">{f.name || `${t("slide")} ${i + 1}`}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
