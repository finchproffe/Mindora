import { useEffect, useState } from "react";
import { useT } from "../i18n";
import { deleteSnapshot, listSnapshots, renameSnapshot, type Snapshot } from "../lib/storage";
import { IconEye, IconPencil, IconTrash } from "./icons";

type Item = Omit<Snapshot, "data">;

export function HistoryPanel({
  sceneId,
  version,
  onSnapshot,
  onPreview,
  onRestore,
  prompt,
}: {
  sceneId: string;
  version: number;
  onSnapshot: () => void;
  onPreview: (key: string) => void;
  onRestore: (key: string) => void;
  prompt: (title: string, initial: string) => Promise<string | null>;
}) {
  const t = useT();
  const [items, setItems] = useState<Item[]>([]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    listSnapshots(sceneId).then((s) => alive && setItems(s));
    return () => {
      alive = false;
    };
  }, [sceneId, version, tick]);

  const groups = new Map<string, Item[]>();
  for (const it of items) {
    const day = new Date(it.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
    groups.set(day, [...(groups.get(day) ?? []), it]);
  }

  return (
    <div className="mdr-panel">
      <div className="mdr-panel__section">
        <p className="mdr-empty">{t("historyHint")}</p>
        <button className="mdr-btn mdr-btn--block" onClick={onSnapshot}>
          {t("snapshotNow")}
        </button>
      </div>
      {items.length === 0 && <p className="mdr-empty">{t("noHistory")}</p>}
      {[...groups.entries()].map(([day, list]) => (
        <div className="mdr-panel__section" key={day}>
          <h4 className="mdr-day">{day}</h4>
          <ul className="mdr-list">
            {list.map((s) => (
              <li key={s.key} className="mdr-list__item mdr-list__item--static">
                <span className="mdr-list__main">
                  <span className="mdr-list__name">
                    {new Date(s.createdAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}
                    {s.label && <b className="mdr-tag">{s.label}</b>}
                  </span>
                  <span className="mdr-list__sub">
                    {s.elementCount} {t("elements")}
                  </span>
                </span>
                <button className="mdr-icon-btn" title={t("preview")} onClick={() => onPreview(s.key)}>
                  <IconEye />
                </button>
                <button
                  className="mdr-icon-btn"
                  title={t("rename")}
                  onClick={async () => {
                    const label = await prompt(t("labelPrompt"), s.label);
                    if (label !== null) {
                      await renameSnapshot(s.key, label);
                      setTick((x) => x + 1);
                    }
                  }}
                >
                  <IconPencil />
                </button>
                <button
                  className="mdr-icon-btn"
                  title={t("delete")}
                  onClick={async () => {
                    await deleteSnapshot(s.key);
                    setTick((x) => x + 1);
                  }}
                >
                  <IconTrash />
                </button>
                <button className="mdr-btn mdr-btn--small" onClick={() => onRestore(s.key)}>
                  {t("restore")}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
