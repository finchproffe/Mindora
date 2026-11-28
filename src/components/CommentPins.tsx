import { sceneCoordsToViewportCoords } from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState } from "@excalidraw/excalidraw/types";
import type { Comment } from "../lib/scene";
import { Avatar } from "./CommentsPanel";

export interface Viewport {
  scrollX: number;
  scrollY: number;
  zoom: AppState["zoom"];
  offsetLeft: number;
  offsetTop: number;
}

export function commentAnchor(c: Comment, elements: Map<string, ExcalidrawElement>) {
  const el = c.elementId ? elements.get(c.elementId) : undefined;
  if (el && !el.isDeleted) return { x: el.x + el.width, y: el.y };
  return { x: c.x, y: c.y };
}

export function CommentPins({
  comments,
  elements,
  viewport,
  activeId,
  onClick,
}: {
  comments: Comment[];
  elements: Map<string, ExcalidrawElement>;
  viewport: Viewport;
  activeId: string | null;
  onClick: (c: Comment) => void;
}) {
  return (
    <div className="mdr-pins">
      {comments
        .filter((c) => !c.resolved)
        .map((c) => {
          const a = commentAnchor(c, elements);
          const p = sceneCoordsToViewportCoords({ sceneX: a.x, sceneY: a.y }, viewport as AppState);
          return (
            <button
              key={c.id}
              className={`mdr-pin ${c.id === activeId ? "is-active" : ""}`}
              style={{ left: p.x, top: p.y }}
              onClick={() => onClick(c)}
              title={c.text}
            >
              <Avatar name={c.author || "?"} />
              {c.replies.length > 0 && <span className="mdr-pin__count">{c.replies.length + 1}</span>}
            </button>
          );
        })}
    </div>
  );
}
