import { useEffect, useRef, useState, type ReactNode } from "react";
import { IconX } from "./icons";
import { useT } from "../i18n";

export function Modal({
  title,
  onClose,
  children,
  width = 480,
  footer,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  width?: number;
  footer?: ReactNode;
}) {
  const t = useT();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return (
    <div className="mdr-modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="mdr-modal" style={{ maxWidth: width }} role="dialog" aria-modal="true" aria-label={title}>
        <div className="mdr-modal__header">
          <h2>{title}</h2>
          <button className="mdr-icon-btn" onClick={onClose} title={t("close")} aria-label={t("close")}>
            <IconX size={20} />
          </button>
        </div>
        <div className="mdr-modal__body">{children}</div>
        {footer && <div className="mdr-modal__footer">{footer}</div>}
      </div>
    </div>
  );
}

export interface PromptRequest {
  title: string;
  label?: string;
  initial?: string;
  confirmLabel?: string;
  resolve: (value: string | null) => void;
}

export function PromptDialog({ req, onDone }: { req: PromptRequest; onDone: () => void }) {
  const t = useT();
  const [value, setValue] = useState(req.initial ?? "");
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    // select the name part, not the extension
    const dot = (req.initial ?? "").lastIndexOf(".");
    ref.current?.setSelectionRange(0, dot > 0 ? dot : (req.initial ?? "").length);
  }, [req.initial]);
  const finish = (v: string | null) => {
    req.resolve(v);
    onDone();
  };
  return (
    <Modal
      title={req.title}
      onClose={() => finish(null)}
      width={420}
      footer={
        <>
          <button className="mdr-btn" onClick={() => finish(null)}>
            {t("cancel")}
          </button>
          <button className="mdr-btn mdr-btn--primary" onClick={() => value.trim() && finish(value.trim())}>
            {req.confirmLabel ?? "OK"}
          </button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (value.trim()) finish(value.trim());
        }}
      >
        {req.label && <label className="mdr-label">{req.label}</label>}
        <input ref={ref} className="mdr-input" value={value} onChange={(e) => setValue(e.target.value)} />
      </form>
    </Modal>
  );
}
