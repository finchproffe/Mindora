import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../i18n";
import {
  baseName,
  dirSupported,
  flattenFiles,
  type WorkspaceFile,
  type WorkspaceFolder,
} from "../lib/fs";
import { getThumb, setThumb, type RecentFile } from "../lib/storage";
import { parseSceneBlob } from "../lib/scene";
import { makeThumbnail } from "../lib/exporting";
import {
  IconChevronDown,
  IconFile,
  IconFilePlus,
  IconFolder,
  IconFolderOpen,
  IconFolderPlus,
  IconPencil,
  IconRefresh,
  IconTrash,
  IconX,
} from "./icons";

export interface FilesPanelProps {
  workspace: WorkspaceFolder | null;
  workspaceName: string | null;
  needsPermission: boolean;
  recent: RecentFile[];
  currentPath: string | null;
  dark: boolean;
  onPickFolder: () => void;
  onReconnect: () => void;
  onCloseFolder: () => void;
  onRefresh: () => void;
  onOpenFile: (f: WorkspaceFile) => void;
  onOpenRecent: (r: RecentFile) => void;
  onRemoveRecent: (r: RecentFile) => void;
  onNewBoard: (folder: WorkspaceFolder) => void;
  onNewFolder: (folder: WorkspaceFolder) => void;
  onRename: (f: WorkspaceFile) => void;
  onDelete: (f: WorkspaceFile) => void;
}

// Generate thumbnails one at a time so a big folder doesn't freeze the page.
let queue: Promise<unknown> = Promise.resolve();
function thumbnailFor(file: WorkspaceFile, dark: boolean): Promise<string> {
  const key = `${file.path}:${file.lastModified}:${file.size}:${dark ? "d" : "l"}`;
  const job = queue.then(async () => {
    const cached = await getThumb(key);
    if (cached !== undefined) return cached;
    try {
      const blob = await file.handle.getFile();
      const scene = await parseSceneBlob(blob, file.name);
      const svg = await makeThumbnail(scene.elements, scene.appState, scene.files, dark);
      await setThumb(key, svg);
      return svg;
    } catch {
      return "";
    }
  });
  queue = job.catch(() => {});
  return job;
}

function Thumb({ file, dark }: { file: WorkspaceFile; dark: boolean }) {
  const [svg, setSvg] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let alive = true;
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        io.disconnect();
        thumbnailFor(file, dark).then((s) => alive && setSvg(s));
      }
    });
    io.observe(el);
    return () => {
      alive = false;
      io.disconnect();
    };
  }, [file, dark]);
  const url = useMemo(
    () => (svg ? URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" })) : null),
    [svg],
  );
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  return (
    <div className="mdr-card__thumb" ref={ref}>
      {url ? <img src={url} alt="" draggable={false} /> : <IconFile />}
    </div>
  );
}

const fmtDate = (ts: number) =>
  new Date(ts).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function FileCard({ file, p }: { file: WorkspaceFile; p: FilesPanelProps }) {
  const t = useT();
  const active = p.currentPath === file.path;
  return (
    <div
      className={`mdr-card ${active ? "is-active" : ""}`}
      onClick={() => p.onOpenFile(file)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => e.key === "Enter" && p.onOpenFile(file)}
      title={file.path}
    >
      <Thumb file={file} dark={p.dark} />
      <div className="mdr-card__meta">
        <div className="mdr-card__name">{baseName(file.name)}</div>
        <div className="mdr-card__date">{active ? t("current") : fmtDate(file.lastModified)}</div>
      </div>
      <div className="mdr-card__actions" onClick={(e) => e.stopPropagation()}>
        <button className="mdr-icon-btn" title={t("rename")} onClick={() => p.onRename(file)}>
          <IconPencil />
        </button>
        <button className="mdr-icon-btn" title={t("delete")} onClick={() => p.onDelete(file)}>
          <IconTrash />
        </button>
      </div>
    </div>
  );
}

function FolderSection({ folder, p, depth }: { folder: WorkspaceFolder; p: FilesPanelProps; depth: number }) {
  const t = useT();
  const [open, setOpen] = useState(true);
  const files = folder.children.filter((c): c is WorkspaceFile => c.kind === "file");
  const folders = folder.children.filter((c): c is WorkspaceFolder => c.kind === "folder");
  return (
    <div className="mdr-folder" style={{ marginLeft: depth ? 8 : 0 }}>
      <div className="mdr-folder__header">
        <button className="mdr-folder__toggle" onClick={() => setOpen(!open)}>
          <span style={{ transform: open ? "none" : "rotate(-90deg)", display: "inline-flex" }}>
            <IconChevronDown />
          </span>
          {open ? <IconFolderOpen /> : <IconFolder />}
          <span className="mdr-folder__name">{folder.name}</span>
        </button>
        <button className="mdr-icon-btn" title={t("newBoard")} onClick={() => p.onNewBoard(folder)}>
          <IconFilePlus />
        </button>
        <button className="mdr-icon-btn" title={t("newFolder")} onClick={() => p.onNewFolder(folder)}>
          <IconFolderPlus />
        </button>
      </div>
      {open && (
        <>
          {files.length > 0 && (
            <div className="mdr-grid">
              {files.map((f) => (
                <FileCard key={f.path} file={f} p={p} />
              ))}
            </div>
          )}
          {folders.map((f) => (
            <FolderSection key={f.path} folder={f} p={p} depth={depth + 1} />
          ))}
          {depth === 0 && files.length === 0 && folders.length === 0 && <p className="mdr-empty">{t("empty")}</p>}
        </>
      )}
    </div>
  );
}

export function FilesPanel(p: FilesPanelProps) {
  const t = useT();
  const [query, setQuery] = useState("");
  const matches = useMemo(() => {
    if (!p.workspace || !query.trim()) return null;
    const q = query.trim().toLowerCase();
    return flattenFiles(p.workspace).filter((f) => f.path.toLowerCase().includes(q));
  }, [p.workspace, query]);

  return (
    <div className="mdr-panel">
      <div className="mdr-panel__section">
        <div className="mdr-panel__title-row">
          <h3>{t("workspace")}</h3>
          {p.workspace && (
            <div className="mdr-row-tight">
              <button className="mdr-icon-btn" title={t("refresh")} onClick={p.onRefresh}>
                <IconRefresh />
              </button>
              <button className="mdr-icon-btn" title={t("closeFolder")} onClick={p.onCloseFolder}>
                <IconX />
              </button>
            </div>
          )}
        </div>
        {!dirSupported ? (
          <p className="mdr-empty">{t("dirNotSupported")}</p>
        ) : p.needsPermission ? (
          <>
            <p className="mdr-empty">{p.workspaceName}</p>
            <button className="mdr-btn mdr-btn--primary mdr-btn--block" onClick={p.onReconnect}>
              <IconFolderOpen /> {t("reconnectFolder")}
            </button>
          </>
        ) : !p.workspace ? (
          <>
            <p className="mdr-empty">{t("noWorkspace")}</p>
            <button className="mdr-btn mdr-btn--primary mdr-btn--block" onClick={p.onPickFolder}>
              <IconFolderOpen /> {t("chooseFolder")}
            </button>
          </>
        ) : (
          <>
            <input
              className="mdr-input mdr-input--search"
              placeholder={t("search")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {matches ? (
              <div className="mdr-grid">
                {matches.map((f) => (
                  <FileCard key={f.path} file={f} p={p} />
                ))}
              </div>
            ) : (
              <FolderSection folder={p.workspace} p={p} depth={0} />
            )}
          </>
        )}
      </div>
      <div className="mdr-panel__section">
        <h3>{t("recent")}</h3>
        {p.recent.length === 0 ? (
          <p className="mdr-empty">{t("noRecent")}</p>
        ) : (
          <ul className="mdr-list">
            {p.recent.map((r) => (
              <li key={`${r.name}-${r.openedAt}`} className="mdr-list__item" onClick={() => p.onOpenRecent(r)}>
                <IconFile />
                <span className="mdr-list__main">
                  <span className="mdr-list__name">{baseName(r.name)}</span>
                  <span className="mdr-list__sub">{fmtDate(r.openedAt)}</span>
                </span>
                <button
                  className="mdr-icon-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    p.onRemoveRecent(r);
                  }}
                >
                  <IconX />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
