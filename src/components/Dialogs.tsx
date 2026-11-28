import { useEffect, useMemo, useState } from "react";
import { Modal } from "./Modal";
import { useT } from "../i18n";
import type { Settings } from "../lib/storage";
import { DEFAULT_MODEL } from "../lib/storage";
import { fsSupported } from "../lib/fs";
import { MindoraLogo } from "./icons";

export function SettingsDialog({
  settings,
  onChange,
  onClose,
}: {
  settings: Settings;
  onChange: (s: Settings) => void;
  onClose: () => void;
}) {
  const t = useT();
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => onChange({ ...settings, [k]: v });
  return (
    <Modal title={t("settingsTitle")} onClose={onClose} width={520}>
      {!fsSupported && <p className="mdr-note mdr-note--warn">{t("browserNote")}</p>}
      <div className="mdr-field">
        <label className="mdr-label">{t("language")}</label>
        <select className="mdr-input" value={settings.lang} onChange={(e) => set("lang", e.target.value as Settings["lang"])}>
          <option value="ru">Русский</option>
          <option value="en">English</option>
        </select>
      </div>
      <div className="mdr-field">
        <label className="mdr-label">{t("yourName")}</label>
        <input className="mdr-input" value={settings.userName} onChange={(e) => set("userName", e.target.value)} />
      </div>
      <label className="mdr-check">
        <input type="checkbox" checked={settings.autosave} onChange={(e) => set("autosave", e.target.checked)} />
        <span>
          <b>{t("autosave")}</b>
          <small>{t("autosaveHint")}</small>
        </span>
      </label>
      <label className="mdr-check">
        <input type="checkbox" checked={settings.watchFile} onChange={(e) => set("watchFile", e.target.checked)} />
        <span>
          <b>{t("watchFile")}</b>
          <small>{t("watchFileHint")}</small>
        </span>
      </label>
      <div className="mdr-field">
        <label className="mdr-label">{t("historyInterval")}</label>
        <input
          className="mdr-input"
          type="number"
          min={0}
          max={240}
          value={settings.historyIntervalMin}
          onChange={(e) => set("historyIntervalMin", Math.max(0, Number(e.target.value) || 0))}
        />
      </div>
      <h3 className="mdr-subheading">{t("aiSection")}</h3>
      <div className="mdr-field">
        <label className="mdr-label">{t("aiKey")}</label>
        <input
          className="mdr-input"
          type="password"
          autoComplete="off"
          placeholder="sk-ant-…"
          value={settings.aiKey}
          onChange={(e) => set("aiKey", e.target.value.trim())}
        />
        <small className="mdr-hint">{t("aiKeyHint")}</small>
      </div>
      <div className="mdr-field">
        <label className="mdr-label">{t("aiModel")}</label>
        <select className="mdr-input" value={settings.aiModel} onChange={(e) => set("aiModel", e.target.value)}>
          <option value={DEFAULT_MODEL}>Claude Opus 5.5</option>
          <option value="claude-sonnet-5-5">Claude Sonnet 5.5</option>
          <option value="claude-haiku-5-5">Claude Haiku 5.5</option>
        </select>
      </div>
    </Modal>
  );
}

export function ShareDialog({ serialized, onClose }: { serialized: () => string; onClose: () => void }) {
  const t = useT();
  const [readonly, setReadonly] = useState(false);
  const [copied, setCopied] = useState(false);
  const [link, setLink] = useState("");
  const data = useMemo(serialized, [serialized]);
  useEffect(() => {
    import("../lib/share").then(({ buildShareLink }) => setLink(buildShareLink(data, readonly)));
    setCopied(false);
  }, [data, readonly]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      /* clipboard blocked — the field stays selectable */
    }
  };
  return (
    <Modal title={t("shareTitle")} onClose={onClose} width={560}>
      <p className="mdr-note">{t("shareHint")}</p>
      <label className="mdr-check mdr-check--inline">
        <input type="checkbox" checked={readonly} onChange={(e) => setReadonly(e.target.checked)} />
        <span>{t("readOnly")}</span>
      </label>
      <div className="mdr-row">
        <input className="mdr-input" readOnly value={link} onFocus={(e) => e.currentTarget.select()} />
        <button className="mdr-btn mdr-btn--primary" onClick={copy}>
          {copied ? t("copied") : t("copy")}
        </button>
      </div>
      {link.length > 30000 && <p className="mdr-note mdr-note--warn">{t("longLink", { n: link.length })}</p>}
    </Modal>
  );
}

export function PdfDialog({
  hasFrames,
  frameCount,
  onExport,
  onClose,
}: {
  hasFrames: boolean;
  frameCount: number;
  onExport: (o: { background: boolean; dark: boolean; scale: number }, progress: (d: number, n: number) => void) => Promise<void>;
  onClose: () => void;
}) {
  const t = useT();
  const [background, setBackground] = useState(true);
  const [dark, setDark] = useState(false);
  const [scale, setScale] = useState(2);
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const [error, setError] = useState("");
  const run = async () => {
    setError("");
    setProgress([0, hasFrames ? frameCount : 1]);
    try {
      await onExport({ background, dark, scale }, (d, n) => setProgress([d, n]));
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setProgress(null);
    }
  };
  return (
    <Modal
      title={t("pdfTitle")}
      onClose={onClose}
      footer={
        <>
          <button className="mdr-btn" onClick={onClose}>
            {t("cancel")}
          </button>
          <button className="mdr-btn mdr-btn--primary" onClick={run} disabled={!!progress}>
            {progress ? `${t("exporting")} ${progress[0]}/${progress[1]}` : t("export")}
          </button>
        </>
      }
    >
      <p className="mdr-note">
        {t("pdfHint")} {hasFrames ? `(${frameCount})` : ""}
      </p>
      <label className="mdr-check mdr-check--inline">
        <input type="checkbox" checked={background} onChange={(e) => setBackground(e.target.checked)} />
        <span>{t("withBackground")}</span>
      </label>
      <label className="mdr-check mdr-check--inline">
        <input type="checkbox" checked={dark} onChange={(e) => setDark(e.target.checked)} />
        <span>{t("darkMode")}</span>
      </label>
      <div className="mdr-field">
        <label className="mdr-label">{t("quality")}</label>
        <div className="mdr-segmented">
          {[1, 2, 3].map((s) => (
            <button key={s} className={scale === s ? "is-active" : ""} onClick={() => setScale(s)}>
              {s}×
            </button>
          ))}
        </div>
      </div>
      {error && <p className="mdr-note mdr-note--warn">{error}</p>}
    </Modal>
  );
}

export function AboutDialog({ onClose, onInstall }: { onClose: () => void; onInstall: (() => void) | null }) {
  const t = useT();
  return (
    <Modal title={t("about")} onClose={onClose} width={460}>
      <div className="mdr-about">
        <MindoraLogo size={56} />
        <div>
          <h3>Mindora</h3>
          <p>{t("aboutText")}</p>
          <p>
            <a href="https://github.com/excalidraw/excalidraw" target="_blank" rel="noreferrer">
              Excalidraw (MIT)
            </a>
          </p>
          {onInstall && (
            <button className="mdr-btn mdr-btn--primary" onClick={onInstall}>
              {t("installApp")}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
