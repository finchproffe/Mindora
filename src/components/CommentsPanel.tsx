import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import type { Comment } from "../lib/scene";
import { IconCheck, IconTrash } from "./icons";

const fmt = (ts: number) =>
  new Date(ts).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function initials(name: string) {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase())
      .join("") || "?"
  );
}

export function Avatar({ name }: { name: string }) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
  return (
    <span className="mdr-avatar" style={{ background: `hsl(${h} 60% 55%)` }}>
      {initials(name)}
    </span>
  );
}

export function CommentsPanel({
  comments,
  activeId,
  hasSelection,
  author,
  onAdd,
  onReply,
  onToggleResolved,
  onDelete,
  onFocus,
}: {
  comments: Comment[];
  activeId: string | null;
  hasSelection: boolean;
  author: string;
  onAdd: (text: string) => void;
  onReply: (id: string, text: string) => void;
  onToggleResolved: (id: string) => void;
  onDelete: (id: string) => void;
  onFocus: (c: Comment) => void;
}) {
  const t = useT();
  const [text, setText] = useState("");
  const [showResolved, setShowResolved] = useState(false);
  const [replies, setReplies] = useState<Record<string, string>>({});
  const activeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [activeId]);

  const visible = comments.filter((c) => showResolved || !c.resolved);
  return (
    <div className="mdr-panel">
      <div className="mdr-panel__section">
        <textarea
          className="mdr-input mdr-textarea"
          placeholder={t("commentPlaceholder")}
          value={text}
          rows={3}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && text.trim()) {
              onAdd(text.trim());
              setText("");
            }
          }}
        />
        <div className="mdr-row mdr-row--between">
          <small className="mdr-hint">{hasSelection ? t("onElement") : t("onCanvas")}</small>
          <button
            className="mdr-btn mdr-btn--primary mdr-btn--small"
            disabled={!text.trim()}
            onClick={() => {
              onAdd(text.trim());
              setText("");
            }}
          >
            {t("addComment")}
          </button>
        </div>
        <label className="mdr-check mdr-check--inline">
          <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} />
          <span>{t("showResolved")}</span>
        </label>
      </div>
      {visible.length === 0 && <p className="mdr-empty">{t("noComments")}</p>}
      {visible.map((c) => (
        <div
          key={c.id}
          ref={c.id === activeId ? activeRef : undefined}
          className={`mdr-thread ${c.id === activeId ? "is-active" : ""} ${c.resolved ? "is-resolved" : ""}`}
          onClick={() => onFocus(c)}
        >
          <div className="mdr-thread__head">
            <Avatar name={c.author || author || "?"} />
            <div className="mdr-thread__who">
              <b>{c.author || t("anonymous")}</b>
              <small>{fmt(c.createdAt)}</small>
            </div>
            <button
              className="mdr-icon-btn"
              title={c.resolved ? t("reopen") : t("resolve")}
              onClick={(e) => {
                e.stopPropagation();
                onToggleResolved(c.id);
              }}
            >
              <IconCheck />
            </button>
            <button
              className="mdr-icon-btn"
              title={t("delete")}
              onClick={(e) => {
                e.stopPropagation();
                onDelete(c.id);
              }}
            >
              <IconTrash />
            </button>
          </div>
          <p className="mdr-thread__text">{c.text}</p>
          {c.replies.map((r) => (
            <div key={r.id} className="mdr-reply">
              <Avatar name={r.author || "?"} />
              <div>
                <div className="mdr-thread__who">
                  <b>{r.author || t("anonymous")}</b>
                  <small>{fmt(r.createdAt)}</small>
                </div>
                <p className="mdr-thread__text">{r.text}</p>
              </div>
            </div>
          ))}
          <form
            className="mdr-row"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              const v = replies[c.id]?.trim();
              if (v) {
                onReply(c.id, v);
                setReplies({ ...replies, [c.id]: "" });
              }
            }}
          >
            <input
              className="mdr-input mdr-input--small"
              placeholder={t("replyPlaceholder")}
              value={replies[c.id] ?? ""}
              onChange={(e) => setReplies({ ...replies, [c.id]: e.target.value })}
            />
          </form>
        </div>
      ))}
    </div>
  );
}
