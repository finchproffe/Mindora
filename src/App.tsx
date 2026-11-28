import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
  DiagramToCodePlugin,
  Excalidraw,
  exportToBlob,
  getCommonBounds,
  MainMenu,
  Sidebar,
  TTDDialog,
  TTDDialogTrigger,
  useHandleLibrary,
  viewportCoordsToSceneCoords,
  WelcomeScreen,
} from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import type { ExcalidrawElement, ExcalidrawFrameLikeElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, BinaryFiles, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { I18nContext, makeT } from "./i18n";
import {
  baseName,
  dirSupported,
  downloadBlob,
  ensureExt,
  fsSupported,
  isAbortError,
  isSceneFileName,
  pickDirectory,
  pickFileToOpen,
  pickSaveHandle,
  renameFile,
  scanDirectory,
  uniqueName,
  verifyPermission,
  writeToHandle,
  type WorkspaceFile,
  type WorkspaceFolder,
} from "./lib/fs";
import {
  type Comment,
  type LoadedScene,
  type MindoraMeta,
  mergeElements,
  mergeMeta,
  newMeta,
  parseSceneBlob,
  parseSceneText,
  sceneSignature,
  serializeScene,
  uid,
} from "./lib/scene";
import {
  addSnapshot,
  getRecent,
  loadDraft,
  loadLibrary,
  loadSettings,
  loadWorkspaceHandle,
  pushRecent,
  readSnapshot,
  removeRecent,
  saveDraft,
  saveLibrary,
  saveSettings,
  saveWorkspaceHandle,
  type RecentFile,
  type Settings,
} from "./lib/storage";
import { clearShareHash, readShareLink } from "./lib/share";
import { exportPdf, makeThumbnail, orderedFrames, renderSvg } from "./lib/exporting";
import { textToMermaid, wireframeToHtml } from "./lib/ai";
import { useSceneTick } from "./lib/hooks";

import { Modal, PromptDialog, type PromptRequest } from "./components/Modal";
import { AboutDialog, PdfDialog, SettingsDialog, ShareDialog } from "./components/Dialogs";
import { FilesPanel } from "./components/FilesPanel";
import { HistoryPanel } from "./components/HistoryPanel";
import { CommentsPanel } from "./components/CommentsPanel";
import { CommentPins, commentAnchor, type Viewport } from "./components/CommentPins";
import { SlidesPanel } from "./components/SlidesPanel";
import { Presentation } from "./components/Presentation";
import {
  IconComment,
  IconFilePlus,
  IconFolderOpen,
  IconHistory,
  IconInfo,
  IconPanel,
  IconPdf,
  IconPlay,
  IconSave,
  IconSaveAs,
  IconSettings,
  IconShare,
  IconSlides,
  IconFolder,
  MindoraLogo,
} from "./components/icons";

const SIDEBAR = "mindora";

// ---------------------------------------------------------------------------
// Boot: decide what to show first — a shared link, the last session, or empty.

interface Boot {
  scene: LoadedScene | null;
  name: string | null;
  handle: FileSystemFileHandle | null;
  dirty: boolean;
  source: "share" | "draft" | "none";
  readonly: boolean;
}

const THEME_KEY = "mindora:theme";
const initialTheme = (() => {
  try {
    const t = localStorage.getItem(THEME_KEY);
    if (t === "dark" || t === "light") return t;
  } catch {
    /* ignore */
  }
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
})() as "light" | "dark";

const bootPromise: Promise<Boot> = (async () => {
  const share = readShareLink();
  if (share) {
    try {
      const scene = parseSceneText(share.data);
      if (!share.readonly) {
        // keep the previous unsaved session in history before replacing it
        const old = await loadDraft();
        if (old?.dirty) {
          try {
            const prev = parseSceneText(old.data);
            await addSnapshot(prev.meta.id, old.name, old.data, prev.elements.length, "auto");
          } catch {
            /* ignore */
          }
        }
        clearShareHash();
      }
      return {
        scene: { ...scene, meta: { ...scene.meta, id: uid() } },
        name: null,
        handle: null,
        dirty: true,
        source: "share",
        readonly: share.readonly,
      };
    } catch {
      clearShareHash();
    }
  }
  const draft = await loadDraft();
  if (draft) {
    try {
      return {
        scene: parseSceneText(draft.data),
        name: draft.name || null,
        handle: draft.handle ?? null,
        dirty: draft.dirty,
        source: "draft",
        readonly: false,
      };
    } catch {
      /* corrupted draft */
    }
  }
  return { scene: null, name: null, handle: null, dirty: false, source: "none", readonly: false };
})();

/** Only the parts of appState that belong to the document. */
type SceneAppState = Pick<AppState, "viewBackgroundColor" | "gridSize" | "gridStep" | "gridModeEnabled">;
function sceneAppState(a: Partial<AppState>): SceneAppState {
  const out: Partial<SceneAppState> = {};
  if (a.viewBackgroundColor) out.viewBackgroundColor = a.viewBackgroundColor;
  if (a.gridSize !== undefined) out.gridSize = a.gridSize;
  if (a.gridStep !== undefined) out.gridStep = a.gridStep;
  if (a.gridModeEnabled !== undefined) out.gridModeEnabled = a.gridModeEnabled;
  // only keys present in the file are set, so missing ones keep their current value
  return out as SceneAppState;
}

const versionsOf = (els: readonly ExcalidrawElement[]) => new Map(els.map((e) => [e.id, e.version]));

/**
 * Three-way merge of a file changed on disk with local unsaved edits.
 * `base` holds element versions as of the last load/save.
 */
function threeWayMerge(
  local: readonly ExcalidrawElement[],
  remote: readonly ExcalidrawElement[],
  base: Map<string, number>,
) {
  const remoteIds = new Set(remote.map((e) => e.id));
  // elements removed on disk that we didn't touch locally → drop them
  const keptLocal = local.filter((e) => {
    if (remoteIds.has(e.id)) return true;
    const baseVersion = base.get(e.id);
    if (baseVersion === undefined) return true; // created locally
    return e.version > baseVersion; // edited locally → keep
  });
  return mergeElements(keptLocal, remote);
}

interface DocState {
  name: string | null;
  hasHandle: boolean;
  writable: boolean;
  dirty: boolean;
  saving: boolean;
}

export default function App() {
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const [settings, setSettingsState] = useState<Settings>(loadSettings);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const t = useMemo(() => makeT(settings.lang), [settings.lang]);
  const tRef = useRef(t);
  tRef.current = t;
  const setSettings = useCallback((s: Settings) => {
    setSettingsState(s);
    saveSettings(s);
  }, []);

  const [theme, setTheme] = useState<"light" | "dark">(initialTheme);
  const [doc, setDoc] = useState<DocState>({ name: null, hasHandle: false, writable: false, dirty: false, saving: false });
  const [meta, setMetaState] = useState<MindoraMeta>(newMeta);
  const metaRef = useRef(meta);
  const [viewMode, setViewMode] = useState(false);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [activeComment, setActiveComment] = useState<string | null>(null);
  const [presentation, setPresentation] = useState<{ start: number; frames: ExcalidrawFrameLikeElement[] } | null>(null);
  const [dialog, setDialog] = useState<null | "settings" | "share" | "pdf" | "about">(null);
  const [promptReq, setPromptReq] = useState<PromptRequest | null>(null);
  const [preview, setPreview] = useState<{ key: string; url: string; date: number } | null>(null);
  const [docked, setDocked] = useState(() => {
    try {
      return localStorage.getItem("mindora:docked") === "1";
    } catch {
      return false;
    }
  });
  const [installPrompt, setInstallPrompt] = useState<any>(null);

  // workspace
  const [wsHandle, setWsHandle] = useState<FileSystemDirectoryHandle | null>(null);
  const [wsTree, setWsTree] = useState<WorkspaceFolder | null>(null);
  const [wsNeedsPermission, setWsNeedsPermission] = useState(false);
  const [recent, setRecent] = useState<RecentFile[]>([]);
  const [currentPath, setCurrentPath] = useState<string | null>(null);

  // Mutable document state used by async code
  const docRef = useRef({
    handle: null as FileSystemFileHandle | null,
    name: null as string | null,
    lastModified: 0,
    lastWrittenText: "",
    savedSig: "",
    base: new Map<string, number>(),
    lastSnapshotAt: 0,
    lastSnapshotSig: "",
    writable: false,
    dirty: false,
    saving: false,
    metaVersion: 0,
    booted: false,
  });

  const updateDoc = useCallback((patch: Partial<DocState>) => {
    const d = docRef.current;
    if (patch.writable !== undefined) d.writable = patch.writable;
    if (patch.dirty !== undefined) d.dirty = patch.dirty;
    if (patch.saving !== undefined) d.saving = patch.saving;
    setDoc((prev) => {
      const next = { ...prev, ...patch };
      return (Object.keys(next) as (keyof DocState)[]).some((k) => next[k] !== prev[k]) ? next : prev;
    });
  }, []);

  const toast = useCallback((message: string, duration = 3000) => {
    apiRef.current?.setToast({ message, duration, closable: true });
  }, []);

  const prompt = useCallback(
    (title: string, initial = "", label?: string) =>
      new Promise<string | null>((resolve) => setPromptReq({ title, initial, label, resolve })),
    [],
  );

  // -------------------------------------------------------------------------
  // Signature / dirty tracking

  const computeSig = useCallback((elements: readonly ExcalidrawElement[], appState: Partial<AppState>) => {
    return `${sceneSignature(elements)}|${appState.viewBackgroundColor}|${appState.gridModeEnabled}|${docRef.current.metaVersion}`;
  }, []);

  const currentSig = useCallback(() => {
    const a = apiRef.current;
    if (!a) return "";
    return computeSig(a.getSceneElementsIncludingDeleted(), a.getAppState());
  }, [computeSig]);

  const serializeCurrent = useCallback(() => {
    const a = apiRef.current!;
    return serializeScene(a.getSceneElementsIncludingDeleted(), a.getAppState(), a.getFiles(), metaRef.current);
  }, []);

  const setMeta = useCallback((m: MindoraMeta, markDirty = true) => {
    metaRef.current = m;
    setMetaState(m);
    if (markDirty) {
      docRef.current.metaVersion++;
      onSceneMaybeChanged();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // -------------------------------------------------------------------------
  // Draft (crash recovery) and autosave timers

  const draftTimer = useRef<number | null>(null);
  const autosaveTimer = useRef<number | null>(null);

  const writeDraftNow = useCallback(() => {
    const a = apiRef.current;
    if (!a || viewModeRef.current) return;
    const d = docRef.current;
    saveDraft({
      data: serializeCurrent(),
      name: d.name ?? "",
      handle: d.handle,
      dirty: d.dirty,
      savedAt: Date.now(),
    });
  }, [serializeCurrent]);

  const scheduleDraft = useCallback(() => {
    if (draftTimer.current) clearTimeout(draftTimer.current);
    draftTimer.current = window.setTimeout(writeDraftNow, 700);
  }, [writeDraftNow]);

  const saveRef = useRef<(o?: { saveAs?: boolean; silent?: boolean; label?: string }) => Promise<boolean>>(async () => false);

  const scheduleAutosave = useCallback(() => {
    if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
    autosaveTimer.current = window.setTimeout(function tick() {
      const d = docRef.current;
      const a = apiRef.current;
      if (!a || !d.dirty || !d.handle || !d.writable || !settingsRef.current.autosave) return;
      const st = a.getAppState();
      // don't write while the user is in the middle of a gesture
      if (st.cursorButton === "down" || st.editingTextElement || st.newElement || d.saving) {
        autosaveTimer.current = window.setTimeout(tick, 800);
        return;
      }
      saveRef.current({ silent: true });
    }, 1200);
  }, []);

  const onSceneMaybeChanged = useCallback(() => {
    const d = docRef.current;
    if (!d.booted) return;
    const sig = currentSig();
    const dirty = sig !== d.savedSig;
    if (dirty !== d.dirty) updateDoc({ dirty });
    scheduleDraft();
    if (dirty) scheduleAutosave();
  }, [currentSig, scheduleAutosave, scheduleDraft, updateDoc]);

  const lastSigRef = useRef("");
  const themeRef = useRef(theme);
  const onChange = useCallback(
    (elements: readonly ExcalidrawElement[], appState: AppState) => {
      if (appState.theme !== themeRef.current) {
        themeRef.current = appState.theme;
        setTheme(appState.theme);
        try {
          localStorage.setItem(THEME_KEY, appState.theme);
        } catch {
          /* ignore */
        }
      }
      const sig = computeSig(elements, appState);
      if (sig === lastSigRef.current) return;
      lastSigRef.current = sig;
      onSceneMaybeChanged();
    },
    [computeSig, onSceneMaybeChanged],
  );

  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;

  // -------------------------------------------------------------------------
  // Loading a scene into the editor

  const fitView = useCallback((a: ExcalidrawImperativeAPI) => {
    requestAnimationFrame(() => {
      const els = a.getSceneElements();
      if (!els.length) return;
      const [x1, y1, x2, y2] = getCommonBounds(els);
      const st = a.getAppState();
      const fits = x2 - x1 < st.width * 0.85 && y2 - y1 < st.height * 0.8;
      a.scrollToContent(els, fits ? { animate: false } : { fitToContent: true, animate: false });
    });
  }, []);

  const loadScene = useCallback(
    (
      scene: LoadedScene,
      info: { handle: FileSystemFileHandle | null; name: string | null; lastModified?: number; text?: string; dirty?: boolean },
    ) => {
      const a = apiRef.current;
      if (!a) return;
      a.updateScene({
        elements: scene.elements,
        appState: {
          ...sceneAppState(scene.appState),
          selectedElementIds: {},
          zoom: { value: 1 as AppState["zoom"]["value"] },
          editingTextElement: null,
        },
        captureUpdate: CaptureUpdateAction.NEVER,
      });
      const files = Object.values(scene.files ?? {});
      if (files.length) a.addFiles(files);
      a.history.clear();
      fitView(a);

      const d = docRef.current;
      d.handle = info.handle;
      d.name = info.name;
      d.lastModified = info.lastModified ?? 0;
      d.lastWrittenText = info.text ?? "";
      d.metaVersion = 0;
      d.base = versionsOf(scene.elements);
      d.lastSnapshotSig = "";
      metaRef.current = scene.meta;
      setMetaState(scene.meta);
      const els = a.getSceneElementsIncludingDeleted();
      const sig = computeSig(els, { ...a.getAppState(), ...sceneAppState(scene.appState) });
      d.savedSig = info.dirty ? "" : sig;
      lastSigRef.current = sig;
      d.booted = true;
      updateDoc({
        name: info.name,
        hasHandle: !!info.handle,
        dirty: !!info.dirty,
        writable: d.writable,
      });
      setActiveComment(null);
      scheduleDraft();
    },
    [computeSig, fitView, scheduleDraft, updateDoc],
  );

  /** Called before replacing the current board. Returns false to cancel. */
  const confirmLeave = useCallback(async () => {
    const d = docRef.current;
    if (!d.dirty) return true;
    if (d.handle && d.writable) {
      if (await saveRef.current({ silent: true })) return true;
    }
    return window.confirm(tRef.current("discardConfirm"));
  }, []);

  const openFile = useCallback(
    async (file: File, handle: FileSystemFileHandle | null) => {
      let scene: LoadedScene;
      let text = "";
      try {
        if (isSceneFileName(file.name)) {
          text = await file.text();
          scene = parseSceneText(text);
        } else {
          scene = await parseSceneBlob(file, file.name);
          handle = null; // never overwrite a PNG/SVG with JSON
        }
      } catch {
        toast(tRef.current("invalidFile"), 5000);
        return;
      }
      const d = docRef.current;
      d.writable = false;
      if (handle) {
        d.writable = await verifyPermission(handle, "readwrite", false);
      }
      loadScene(scene, {
        handle,
        name: handle ? handle.name : ensureExt(baseName(file.name)),
        lastModified: file.lastModified,
        text,
      });
      setViewMode(false);
      if (handle) {
        pushRecent(handle).then(() => getRecent().then(setRecent));
        if (!d.writable && settingsRef.current.autosave) {
          // ask once for write access so autosave can work (needs a recent click)
          const ok = await verifyPermission(handle, "readwrite", true);
          if (ok) updateDoc({ writable: true });
        }
      }
    },
    [loadScene, toast, updateDoc],
  );

  const openFileDialog = useCallback(async () => {
    if (!(await confirmLeave())) return;
    try {
      const { file, handle } = await pickFileToOpen();
      await openFile(file, handle);
    } catch (e) {
      if (!isAbortError(e)) toast(tRef.current("invalidFile"), 5000);
    }
  }, [confirmLeave, openFile, toast]);

  const openHandle = useCallback(
    async (handle: FileSystemFileHandle) => {
      if (!(await confirmLeave())) return;
      try {
        if (!(await verifyPermission(handle, "read", true))) return;
        await openFile(await handle.getFile(), handle);
      } catch {
        toast(tRef.current("invalidFile"), 5000);
      }
    },
    [confirmLeave, openFile, toast],
  );

  const newBoard = useCallback(async () => {
    if (!(await confirmLeave())) return;
    docRef.current.writable = false;
    loadScene({ elements: [], appState: {}, files: {}, meta: newMeta() }, { handle: null, name: null });
    setViewMode(false);
  }, [confirmLeave, loadScene]);

  // -------------------------------------------------------------------------
  // Saving

  const refreshWorkspaceRef = useRef<() => void>(() => {});

  const save = useCallback(
    async ({ saveAs = false, silent = false, label = "" }: { saveAs?: boolean; silent?: boolean; label?: string } = {}) => {
      const a = apiRef.current;
      const d = docRef.current;
      if (!a || d.saving) return false;
      const elements = a.getSceneElementsIncludingDeleted();
      const appState = a.getAppState();
      const sig = computeSig(elements, appState);
      const text = serializeScene(elements, appState, a.getFiles(), metaRef.current);
      const fallbackName = ensureExt(d.name ? baseName(d.name) : tRef.current("untitled"));
      let handle = d.handle;
      let downloaded = false;
      updateDoc({ saving: true });
      try {
        if (handle && !saveAs) {
          const ok = await verifyPermission(handle, "readwrite", !silent);
          if (!ok) {
            updateDoc({ writable: false });
            return false;
          }
          await writeToHandle(handle, text);
        } else if (fsSupported) {
          handle = await pickSaveHandle(fallbackName, wsHandleRef.current ?? undefined);
          await writeToHandle(handle, text);
          d.handle = handle;
          d.name = handle.name;
          pushRecent(handle).then(() => getRecent().then(setRecent));
        } else {
          downloadBlob(fallbackName, text);
          d.name = fallbackName;
          downloaded = true;
        }
        if (handle) {
          try {
            d.lastModified = (await handle.getFile()).lastModified;
          } catch {
            /* ignore */
          }
        }
        d.lastWrittenText = text;
        d.base = versionsOf(elements);
        d.savedSig = sig;
        updateDoc({
          name: d.name,
          hasHandle: !!d.handle,
          writable: !!d.handle,
          dirty: currentSig() !== sig,
        });

        // version history snapshot
        const now = Date.now();
        const interval = settingsRef.current.historyIntervalMin * 60_000;
        const minGap = silent ? interval : 60_000;
        if (label || (sig !== d.lastSnapshotSig && now - d.lastSnapshotAt >= minGap)) {
          d.lastSnapshotAt = now;
          d.lastSnapshotSig = sig;
          addSnapshot(
            metaRef.current.id,
            d.name ?? fallbackName,
            text,
            elements.filter((e) => !e.isDeleted).length,
            label,
          ).then(() => setHistoryVersion((v) => v + 1));
        }
        writeDraftNow();
        if (!silent) {
          toast(downloaded ? tRef.current("downloaded") : tRef.current("savedToDisk"), 2000);
          refreshWorkspaceRef.current();
        }
        return true;
      } catch (e) {
        if (!isAbortError(e)) {
          console.error(e);
          toast(`${tRef.current("saveError")}: ${e instanceof Error ? e.message : e}`, 6000);
        }
        return false;
      } finally {
        updateDoc({ saving: false });
        // edits made while saving still need to be written
        if (docRef.current.dirty) scheduleAutosave();
      }
    },
    [computeSig, currentSig, scheduleAutosave, toast, updateDoc, writeDraftNow],
  );
  saveRef.current = save;

  // -------------------------------------------------------------------------
  // Boot

  useEffect(() => {
    if (!api) return;
    apiRef.current = api;
    let cancelled = false;
    bootPromise.then(async (b) => {
      if (cancelled) return;
      const d = docRef.current;
      d.handle = b.handle;
      d.name = b.name;
      if (b.scene) {
        metaRef.current = b.scene.meta;
        setMetaState(b.scene.meta);
        d.base = versionsOf(b.scene.elements);
      }
      if (b.handle) {
        d.writable = await verifyPermission(b.handle, "readwrite", false);
        try {
          const f = await b.handle.getFile();
          d.lastModified = f.lastModified;
        } catch {
          /* no read permission yet */
        }
      }
      // wait a frame so the initial scene is applied before taking the baseline
      requestAnimationFrame(() => {
        const sig = currentSig();
        lastSigRef.current = sig;
        d.savedSig = b.dirty ? "" : sig;
        d.booted = true;
        updateDoc({ name: b.name, hasHandle: !!b.handle, writable: d.writable, dirty: b.dirty });
        if (b.source === "share") {
          setViewMode(b.readonly);
          toast(tRef.current("sharedOpened"), 5000);
        }
      });
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  const initialData = useMemo(
    () =>
      bootPromise.then((b) =>
        b.scene
          ? {
              elements: b.scene.elements,
              appState: { ...sceneAppState(b.scene.appState), theme: initialTheme },
              files: b.scene.files,
              scrollToContent: true,
            }
          : { appState: { theme: initialTheme } },
      ),
    [],
  );

  // open files passed by the OS ("Open with Mindora" when installed as an app)
  useEffect(() => {
    if (!api || !window.launchQueue) return;
    window.launchQueue.setConsumer(async (params) => {
      const handle = params.files?.[0];
      if (handle) await openHandle(handle);
    });
  }, [api, openHandle]);

  // -------------------------------------------------------------------------
  // Watch the open file for changes made outside Mindora (another tab, another
  // app, or a sync client like Dropbox / Google Drive / OneDrive / iCloud).

  useEffect(() => {
    if (!api) return;
    const id = window.setInterval(async () => {
      const d = docRef.current;
      if (!settingsRef.current.watchFile || !d.handle || d.saving || document.visibilityState !== "visible") return;
      let file: File;
      try {
        if (!(await verifyPermission(d.handle, "read", false))) return;
        file = await d.handle.getFile();
      } catch {
        return;
      }
      if (!d.lastModified || file.lastModified <= d.lastModified) return;
      const text = await file.text();
      d.lastModified = file.lastModified;
      if (text === d.lastWrittenText) return;
      let remote: LoadedScene;
      try {
        remote = parseSceneText(text);
      } catch {
        return; // half-written file; try again next tick
      }
      d.lastWrittenText = text;
      const a = apiRef.current!;
      const files = Object.values(remote.files ?? {});
      if (files.length) a.addFiles(files);
      if (!d.dirty) {
        a.updateScene({
          elements: remote.elements,
          appState: sceneAppState(remote.appState),
          captureUpdate: CaptureUpdateAction.NEVER,
        });
        metaRef.current = { ...remote.meta, id: metaRef.current.id };
        setMetaState(metaRef.current);
        d.base = versionsOf(remote.elements);
        const sig = currentSig();
        d.savedSig = sig;
        lastSigRef.current = sig;
        toast(tRef.current("fileUpdated"));
      } else {
        const merged = threeWayMerge(a.getSceneElementsIncludingDeleted(), remote.elements, d.base);
        a.updateScene({ elements: merged, captureUpdate: CaptureUpdateAction.NEVER });
        metaRef.current = mergeMeta(metaRef.current, remote.meta);
        setMetaState(metaRef.current);
        d.base = versionsOf(remote.elements);
        d.metaVersion++;
        onSceneMaybeChanged();
        toast(tRef.current("fileMerged"));
      }
      scheduleDraft();
    }, 2000);
    return () => clearInterval(id);
  }, [api, currentSig, onSceneMaybeChanged, scheduleDraft, toast]);

  // -------------------------------------------------------------------------
  // Workspace folder

  const wsHandleRef = useRef<FileSystemDirectoryHandle | null>(null);
  wsHandleRef.current = wsHandle && !wsNeedsPermission ? wsHandle : null;

  const scanWorkspace = useCallback(async (h: FileSystemDirectoryHandle) => {
    try {
      setWsTree(await scanDirectory(h));
      setWsNeedsPermission(false);
    } catch (e) {
      console.error(e);
      setWsNeedsPermission(true);
    }
  }, []);

  useEffect(() => {
    getRecent().then(setRecent);
    loadWorkspaceHandle().then(async (h) => {
      if (!h) return;
      setWsHandle(h);
      if (await verifyPermission(h, "readwrite", false)) scanWorkspace(h);
      else setWsNeedsPermission(true);
    });
  }, [scanWorkspace]);

  const refreshWorkspace = useCallback(() => {
    if (wsHandle && !wsNeedsPermission) scanWorkspace(wsHandle);
  }, [wsHandle, wsNeedsPermission, scanWorkspace]);
  refreshWorkspaceRef.current = refreshWorkspace;

  const pickFolder = useCallback(async () => {
    try {
      const h = await pickDirectory();
      setWsHandle(h);
      saveWorkspaceHandle(h);
      await scanWorkspace(h);
      apiRef.current?.toggleSidebar({ name: SIDEBAR, tab: "files", force: true });
    } catch (e) {
      if (!isAbortError(e)) console.error(e);
    }
  }, [scanWorkspace]);

  const reconnectFolder = useCallback(async () => {
    if (wsHandle && (await verifyPermission(wsHandle, "readwrite", true))) scanWorkspace(wsHandle);
  }, [wsHandle, scanWorkspace]);

  const closeFolder = useCallback(() => {
    setWsHandle(null);
    setWsTree(null);
    setWsNeedsPermission(false);
    saveWorkspaceHandle(null);
  }, []);

  // path of the open file inside the workspace (to highlight it)
  useEffect(() => {
    let alive = true;
    const h = docRef.current.handle;
    if (!wsHandle || !h || wsNeedsPermission) {
      setCurrentPath(null);
      return;
    }
    wsHandle
      .resolve(h)
      .then((parts) => alive && setCurrentPath(parts ? parts.join("/") : null))
      .catch(() => alive && setCurrentPath(null));
    return () => {
      alive = false;
    };
  }, [wsHandle, wsTree, wsNeedsPermission, doc.name, doc.hasHandle]);

  const newBoardInFolder = useCallback(
    async (folder: WorkspaceFolder) => {
      const name = await prompt(tRef.current("newBoardName"), tRef.current("untitled"));
      if (!name) return;
      if (!(await confirmLeave())) return;
      try {
        const fileName = await uniqueName(folder.handle, ensureExt(name));
        const handle = await folder.handle.getFileHandle(fileName, { create: true });
        const meta = newMeta();
        const text = serializeScene([], { viewBackgroundColor: "#ffffff" }, {}, meta);
        await writeToHandle(handle, text);
        const file = await handle.getFile();
        docRef.current.writable = true;
        loadScene({ elements: [], appState: {}, files: {}, meta }, { handle, name: handle.name, lastModified: file.lastModified, text });
        setViewMode(false);
        pushRecent(handle).then(() => getRecent().then(setRecent));
        refreshWorkspace();
      } catch (e) {
        toast(`${tRef.current("saveError")}: ${e instanceof Error ? e.message : e}`, 6000);
      }
    },
    [confirmLeave, loadScene, prompt, refreshWorkspace, toast],
  );

  const newFolder = useCallback(
    async (folder: WorkspaceFolder) => {
      const name = await prompt(tRef.current("newFolderName"), "");
      if (!name) return;
      try {
        await folder.handle.getDirectoryHandle(name.replace(/[\\/:*?"<>|]/g, "_"), { create: true });
        refreshWorkspace();
      } catch (e) {
        toast(String(e), 5000);
      }
    },
    [prompt, refreshWorkspace, toast],
  );

  const renameWsFile = useCallback(
    async (f: WorkspaceFile) => {
      const name = await prompt(tRef.current("rename"), f.name);
      if (!name || name === f.name) return;
      try {
        const isCurrent = docRef.current.handle ? await f.handle.isSameEntry(docRef.current.handle) : false;
        const next = await renameFile(f.parent, f.handle, await uniqueName(f.parent, ensureExt(name)));
        if (isCurrent) {
          docRef.current.handle = next;
          docRef.current.name = next.name;
          try {
            docRef.current.lastModified = (await next.getFile()).lastModified;
          } catch {
            /* ignore */
          }
          updateDoc({ name: next.name, hasHandle: true });
          scheduleDraft();
        }
        refreshWorkspace();
      } catch (e) {
        toast(String(e), 5000);
      }
    },
    [prompt, refreshWorkspace, scheduleDraft, toast, updateDoc],
  );

  const deleteWsFile = useCallback(
    async (f: WorkspaceFile) => {
      if (!window.confirm(tRef.current("deleteConfirm", { name: f.name }))) return;
      try {
        const isCurrent = docRef.current.handle ? await f.handle.isSameEntry(docRef.current.handle) : false;
        await f.parent.removeEntry(f.name);
        if (isCurrent) {
          docRef.current.handle = null;
          docRef.current.savedSig = "";
          updateDoc({ hasHandle: false, writable: false, dirty: true });
          scheduleDraft();
        }
        refreshWorkspace();
      } catch (e) {
        toast(String(e), 5000);
      }
    },
    [refreshWorkspace, scheduleDraft, toast, updateDoc],
  );

  // -------------------------------------------------------------------------
  // Library persistence (shape templates) in this browser

  const libraryAdapter = useMemo(
    () => ({
      load: async () => ({ libraryItems: ((await loadLibrary()) as any) ?? [] }),
      save: async ({ libraryItems }: { libraryItems: unknown }) => saveLibrary(libraryItems),
    }),
    [],
  );
  useHandleLibrary({ excalidrawAPI: api, adapter: libraryAdapter as any });

  // -------------------------------------------------------------------------
  // Keyboard shortcuts, drag & drop, unload guard, title

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const k = e.key.toLowerCase();
      if (k === "s" || k === "ы") {
        e.preventDefault();
        e.stopPropagation();
        saveRef.current({ saveAs: e.shiftKey });
      } else if ((k === "o" || k === "щ") && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        openFileDialog();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [openFileDialog]);

  const onDropCapture = useCallback(
    (e: React.DragEvent) => {
      const item = e.dataTransfer?.items?.[0];
      const file = e.dataTransfer?.files?.[0];
      if (!item || !file || !isSceneFileName(file.name)) return;
      e.preventDefault();
      e.stopPropagation();
      const handlePromise = item.getAsFileSystemHandle?.() ?? Promise.resolve(null);
      (async () => {
        if (!(await confirmLeave())) return;
        const handle = (await handlePromise.catch(() => null)) as FileSystemFileHandle | null;
        await openFile(file, handle && handle.kind === "file" ? handle : null);
      })();
    },
    [confirmLeave, openFile],
  );

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const d = docRef.current;
      writeDraftNow();
      if (d.dirty && !viewModeRef.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [writeDraftNow]);

  useEffect(() => {
    const name = doc.name ? baseName(doc.name) : t("untitled");
    document.title = `${doc.dirty ? "● " : ""}${name} — Mindora`;
  }, [doc.name, doc.dirty, t]);

  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    return () => window.removeEventListener("beforeinstallprompt", onPrompt);
  }, []);

  // -------------------------------------------------------------------------
  // Comments

  const centerOn = useCallback((x: number, y: number) => {
    const a = apiRef.current;
    if (!a) return;
    const st = a.getAppState();
    a.updateScene({
      appState: {
        scrollX: st.width / 2 / st.zoom.value - x,
        scrollY: st.height / 2 / st.zoom.value - y,
      },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  }, []);

  const addComment = useCallback(
    (text: string) => {
      const a = apiRef.current;
      if (!a) return;
      const st = a.getAppState();
      const sel = Object.keys(st.selectedElementIds).filter((id) => st.selectedElementIds[id]);
      const elementId = sel[0] ?? null;
      const center = viewportCoordsToSceneCoords(
        { clientX: st.offsetLeft + st.width / 2, clientY: st.offsetTop + st.height / 2 },
        st,
      );
      const c: Comment = {
        id: uid(),
        elementId,
        x: center.x,
        y: center.y,
        author: settingsRef.current.userName,
        text,
        createdAt: Date.now(),
        resolved: false,
        replies: [],
      };
      setMeta({ ...metaRef.current, comments: [...metaRef.current.comments, c] });
      setActiveComment(c.id);
    },
    [setMeta],
  );

  const updateComment = useCallback(
    (id: string, fn: (c: Comment) => Comment | null) => {
      const comments = metaRef.current.comments
        .map((c) => (c.id === id ? fn(c) : c))
        .filter((c): c is Comment => !!c);
      setMeta({ ...metaRef.current, comments });
    },
    [setMeta],
  );

  const focusComment = useCallback(
    (c: Comment) => {
      const a = apiRef.current;
      if (!a) return;
      setActiveComment(c.id);
      const els = new Map(a.getSceneElements().map((e) => [e.id, e as ExcalidrawElement]));
      const el = c.elementId ? els.get(c.elementId) : undefined;
      if (el) {
        a.scrollToContent(el, { animate: true });
        a.updateScene({ appState: { selectedElementIds: { [el.id]: true } }, captureUpdate: CaptureUpdateAction.NEVER });
      } else {
        const p = commentAnchor(c, els);
        centerOn(p.x, p.y);
      }
    },
    [centerOn],
  );

  // -------------------------------------------------------------------------
  // Slides / presentation / PDF

  const frameThumb = useCallback(async (frame: ExcalidrawFrameLikeElement) => {
    const a = apiRef.current!;
    const svg = await renderSvg({
      elements: a.getSceneElements(),
      appState: a.getAppState(),
      files: a.getFiles(),
      frame,
      inlineFonts: false,
      dark: a.getAppState().theme === "dark",
    });
    return URL.createObjectURL(new Blob([svg.outerHTML], { type: "image/svg+xml" }));
  }, []);

  const startPresentation = useCallback(
    (start = 0) => {
      const a = apiRef.current;
      if (!a) return;
      const frames = orderedFrames(a.getSceneElements(), metaRef.current.slides);
      if (!frames.length) {
        a.toggleSidebar({ name: SIDEBAR, tab: "slides", force: true });
        toast(tRef.current("noSlides"), 4000);
        return;
      }
      setPresentation({ start, frames });
    },
    [toast],
  );

  const renderSlide = useCallback(
    async (i: number) => {
      const a = apiRef.current!;
      const frame = presentation!.frames[i];
      const svg = await renderSvg({
        elements: a.getSceneElements(),
        appState: a.getAppState(),
        files: a.getFiles(),
        frame,
        dark: a.getAppState().theme === "dark",
      });
      svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
      return svg.outerHTML;
    },
    [presentation],
  );

  const addSlide = useCallback(() => {
    const a = apiRef.current;
    if (!a) return;
    const frames = orderedFrames(a.getSceneElements(), metaRef.current.slides);
    const last = frames[frames.length - 1];
    let x = 0;
    let y = 0;
    const w = last?.width ?? 1280;
    const h = last?.height ?? 720;
    if (last) {
      x = last.x + last.width + 100;
      y = last.y;
    } else {
      const els = a.getSceneElements();
      if (els.length) {
        const [, y1, x2] = getCommonBounds(els);
        x = x2 + 100;
        y = y1;
      }
    }
    const [frame] = convertToExcalidrawElements([
      { type: "frame", x, y, width: w, height: h, children: [], name: `${tRef.current("slide")} ${frames.length + 1}` },
    ]);
    a.updateScene({
      elements: [...a.getSceneElementsIncludingDeleted(), frame],
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    setMeta({ ...metaRef.current, slides: [...frames.map((f) => f.id), frame.id] });
    requestAnimationFrame(() => a.scrollToContent(frame, { fitToViewport: true, viewportZoomFactor: 0.8, animate: true }));
  }, [setMeta]);

  const doExportPdf = useCallback(
    async (o: { background: boolean; dark: boolean; scale: number }, progress: (d: number, n: number) => void) => {
      const a = apiRef.current!;
      const blob = await exportPdf({
        elements: a.getSceneElements(),
        appState: a.getAppState(),
        files: a.getFiles() as BinaryFiles,
        order: metaRef.current.slides,
        background: o.background,
        dark: o.dark,
        scale: o.scale,
        onProgress: progress,
      });
      const name = `${baseName(docRef.current.name ?? tRef.current("untitled"))}.pdf`;
      if (fsSupported) {
        try {
          const h = await window.showSaveFilePicker!({
            suggestedName: name,
            types: [{ description: "PDF", accept: { "application/pdf": [".pdf"] } }],
          });
          await writeToHandle(h, blob);
          return;
        } catch (e) {
          if (isAbortError(e)) return;
        }
      }
      downloadBlob(name, blob);
    },
    [],
  );

  // -------------------------------------------------------------------------
  // Version history

  const takeSnapshot = useCallback(async () => {
    const a = apiRef.current;
    if (!a) return;
    const label = await prompt(tRef.current("labelPrompt"), new Date().toLocaleString());
    if (label === null) return;
    const text = serializeCurrent();
    await addSnapshot(
      metaRef.current.id,
      docRef.current.name ?? tRef.current("untitled"),
      text,
      a.getSceneElements().length,
      label,
    );
    setHistoryVersion((v) => v + 1);
  }, [prompt, serializeCurrent]);

  const previewSnapshot = useCallback(async (key: string) => {
    const text = await readSnapshot(key);
    if (!text) return;
    const scene = parseSceneText(text);
    const svg = await makeThumbnail(scene.elements, scene.appState, scene.files, themeRef.current === "dark");
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    setPreview({ key, url, date: Number(key.split(":").pop()) });
  }, []);

  const restoreSnapshot = useCallback(
    async (key: string) => {
      const a = apiRef.current;
      const text = await readSnapshot(key);
      if (!a || !text) return;
      const scene = parseSceneText(text);
      const files = Object.values(scene.files ?? {});
      if (files.length) a.addFiles(files);
      // keep deleted copies of current elements so undo (Ctrl+Z) brings them back
      const restoredIds = new Set(scene.elements.map((e) => e.id));
      const removed = a
        .getSceneElementsIncludingDeleted()
        .filter((e) => !restoredIds.has(e.id))
        .map((e) => ({ ...e, isDeleted: true, version: e.version + 1 }));
      const current = new Map(a.getSceneElementsIncludingDeleted().map((e) => [e.id, e]));
      const restored = scene.elements.map((e) => {
        const cur = current.get(e.id);
        return cur ? { ...e, version: Math.max(cur.version, e.version) + 1 } : e;
      });
      a.updateScene({
        elements: [...restored, ...removed],
        appState: sceneAppState(scene.appState),
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      setMeta({ ...scene.meta, id: metaRef.current.id });
      setPreview(null);
      toast(tRef.current("restored"), 4000);
    },
    [setMeta, toast],
  );

  // -------------------------------------------------------------------------
  // AI

  const onTextSubmit = useCallback(async (input: string) => {
    const s = settingsRef.current;
    if (!s.aiKey) return { error: new Error(tRef.current("aiNoKey")) };
    try {
      return { generatedResponse: await textToMermaid(s.aiKey, s.aiModel, input) };
    } catch (e) {
      return { error: e instanceof Error ? e : new Error(String(e)) };
    }
  }, []);

  const generateCode = useCallback(
    async ({ frame, children }: { frame: ExcalidrawFrameLikeElement; children: readonly ExcalidrawElement[] }) => {
      const s = settingsRef.current;
      const a = apiRef.current!;
      if (!s.aiKey) {
        return {
          html: `<html><body style="font-family:sans-serif;padding:24px;color:#444">${tRef.current("aiNoKey")}</body></html>`,
        };
      }
      const blob = await exportToBlob({
        elements: children,
        appState: { ...a.getAppState(), exportBackground: true, viewBackgroundColor: "#ffffff", exportWithDarkMode: false },
        files: a.getFiles(),
        exportingFrame: frame,
        mimeType: "image/png",
        maxWidthOrHeight: 1568,
      });
      const dataUrl = await new Promise<string>((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(r.result as string);
        r.onerror = rej;
        r.readAsDataURL(blob);
      });
      const texts = children
        .filter((e) => e.type === "text")
        .map((e) => (e as { text?: string }).text ?? "")
        .join("\n");
      return { html: await wireframeToHtml(s.aiKey, s.aiModel, dataUrl, texts) };
    },
    [],
  );

  // -------------------------------------------------------------------------
  // UI

  const docName = doc.name ? baseName(doc.name) : t("untitled");
  const status = doc.saving
    ? t("saving")
    : !doc.hasHandle
      ? t("notOnDisk")
      : doc.dirty
        ? doc.writable
          ? t("unsaved")
          : t("readOnlyFile")
        : t("saved");
  const statusKind = doc.saving ? "saving" : !doc.hasHandle || doc.dirty ? "warn" : "ok";

  const renderTopRightUI = useCallback(
    (isMobile: boolean) => (
      <div className="mdr-topright">
        {viewMode ? (
          <>
            <span className="mdr-badge">{t("viewOnlyBadge")}</span>
            <button
              className="mdr-btn mdr-btn--primary"
              onClick={() => {
                setViewMode(false);
                clearShareHash();
                onSceneMaybeChanged();
              }}
            >
              {t("editCopy")}
            </button>
          </>
        ) : (
          <>
            {!isMobile && (
              <div className={`mdr-status mdr-status--${statusKind}`} title={doc.name ?? ""}>
                <span className="mdr-status__dot" />
                <span className="mdr-status__name">{docName}</span>
                <span className="mdr-status__text">{status}</span>
              </div>
            )}
            <button
              className={`mdr-btn ${doc.dirty || !doc.hasHandle ? "mdr-btn--primary" : ""}`}
              onClick={() => save()}
              title={`${t("save")} (Ctrl+S)`}
            >
              <IconSave />
              {!isMobile && <span>{t("save")}</span>}
            </button>
          </>
        )}
        <Sidebar.Trigger name={SIDEBAR} tab="files" icon={<IconPanel />} title={t("files")} className="mdr-sidebar-trigger" />
      </div>
    ),
    [doc, docName, onSceneMaybeChanged, save, status, statusKind, t, viewMode],
  );

  const UIOptions = useMemo(
    () => ({
      canvasActions: {
        loadScene: false,
        saveToActiveFile: false,
        export: false as const,
        saveAsImage: true,
        toggleTheme: true,
        changeViewBackgroundColor: true,
        clearCanvas: true,
      },
    }),
    [],
  );

  return (
    <I18nContext.Provider value={t}>
      <div className={`mdr-root ${theme === "dark" ? "mdr-dark" : ""}`} onDropCapture={onDropCapture}>
        <Excalidraw
          excalidrawAPI={setApi}
          initialData={initialData}
          onChange={onChange}
          langCode={settings.lang === "ru" ? "ru-RU" : "en"}
          name={docName}
          viewModeEnabled={viewMode}
          renderTopRightUI={renderTopRightUI}
          UIOptions={UIOptions}
          libraryReturnUrl={window.location.origin + window.location.pathname}
          aiEnabled
          handleKeyboardGlobally
        >
          <MainMenu>
            <MainMenu.Item icon={<IconFolderOpen />} onSelect={openFileDialog} shortcut="Ctrl+O">
              {t("open")}
            </MainMenu.Item>
            <MainMenu.Item icon={<IconSave />} onSelect={() => save()} shortcut="Ctrl+S">
              {t("save")}
            </MainMenu.Item>
            <MainMenu.Item icon={<IconSaveAs />} onSelect={() => save({ saveAs: true })} shortcut="Ctrl+Shift+S">
              {t("saveAs")}
            </MainMenu.Item>
            <MainMenu.Item icon={<IconFilePlus />} onSelect={newBoard}>
              {t("newBoard")}
            </MainMenu.Item>
            {dirSupported && (
              <MainMenu.Item icon={<IconFolder />} onSelect={pickFolder}>
                {t("openFolder")}
              </MainMenu.Item>
            )}
            <MainMenu.Separator />
            <MainMenu.DefaultItems.SaveAsImage />
            <MainMenu.Item icon={<IconPdf />} onSelect={() => setDialog("pdf")}>
              {t("exportPdf")}
            </MainMenu.Item>
            <MainMenu.Item icon={<IconShare />} onSelect={() => setDialog("share")}>
              {t("share")}
            </MainMenu.Item>
            <MainMenu.Item icon={<IconPlay />} onSelect={() => startPresentation(0)}>
              {t("present")}
            </MainMenu.Item>
            <MainMenu.Separator />
            <MainMenu.DefaultItems.CommandPalette />
            <MainMenu.DefaultItems.SearchMenu />
            <MainMenu.DefaultItems.Help />
            <MainMenu.DefaultItems.ClearCanvas />
            <MainMenu.Separator />
            <MainMenu.Item icon={<IconSettings />} onSelect={() => setDialog("settings")}>
              {t("settings")}
            </MainMenu.Item>
            <MainMenu.Item icon={<IconInfo />} onSelect={() => setDialog("about")}>
              {t("about")}
            </MainMenu.Item>
            <MainMenu.Separator />
            <MainMenu.DefaultItems.ToggleTheme />
            <MainMenu.DefaultItems.ChangeCanvasBackground />
          </MainMenu>

          <WelcomeScreen>
            <WelcomeScreen.Hints.MenuHint />
            <WelcomeScreen.Hints.ToolbarHint />
            <WelcomeScreen.Hints.HelpHint />
            <WelcomeScreen.Center>
              <WelcomeScreen.Center.Logo>
                <div className="mdr-welcome-logo">
                  <MindoraLogo size={44} />
                  <span>Mindora</span>
                </div>
              </WelcomeScreen.Center.Logo>
              <WelcomeScreen.Center.Heading>{t("welcomeHeading")}</WelcomeScreen.Center.Heading>
              <WelcomeScreen.Center.Menu>
                <WelcomeScreen.Center.MenuItem onSelect={openFileDialog} shortcut="Ctrl+O" icon={<IconFolderOpen />}>
                  {t("open")}
                </WelcomeScreen.Center.MenuItem>
                {dirSupported && (
                  <WelcomeScreen.Center.MenuItem onSelect={pickFolder} icon={<IconFolder />}>
                    {t("openFolder")}
                  </WelcomeScreen.Center.MenuItem>
                )}
                <WelcomeScreen.Center.MenuItem onSelect={() => startPresentation(0)} icon={<IconPlay />}>
                  {t("present")}
                </WelcomeScreen.Center.MenuItem>
                <WelcomeScreen.Center.MenuItemHelp />
              </WelcomeScreen.Center.Menu>
            </WelcomeScreen.Center>
          </WelcomeScreen>

          <Sidebar
            name={SIDEBAR}
            docked={docked}
            onDock={(v) => {
              setDocked(v);
              try {
                localStorage.setItem("mindora:docked", v ? "1" : "0");
              } catch {
                /* ignore */
              }
            }}
            className="mdr-sidebar"
          >
            <Sidebar.Tabs>
              <Sidebar.Header>
                <Sidebar.TabTriggers>
                  <Sidebar.TabTrigger tab="files" title={t("files")}>
                    <IconFolder />
                  </Sidebar.TabTrigger>
                  <Sidebar.TabTrigger tab="slides" title={t("slides")}>
                    <IconSlides />
                  </Sidebar.TabTrigger>
                  <Sidebar.TabTrigger tab="comments" title={t("comments")}>
                    <IconComment />
                    {meta.comments.filter((c) => !c.resolved).length > 0 && (
                      <span className="mdr-tab-badge">{meta.comments.filter((c) => !c.resolved).length}</span>
                    )}
                  </Sidebar.TabTrigger>
                  <Sidebar.TabTrigger tab="history" title={t("history")}>
                    <IconHistory />
                  </Sidebar.TabTrigger>
                </Sidebar.TabTriggers>
              </Sidebar.Header>
              <Sidebar.Tab tab="files">
                <FilesPanel
                  workspace={wsTree}
                  workspaceName={wsHandle?.name ?? null}
                  needsPermission={wsNeedsPermission}
                  recent={recent}
                  currentPath={currentPath}
                  dark={theme === "dark"}
                  onPickFolder={pickFolder}
                  onReconnect={reconnectFolder}
                  onCloseFolder={closeFolder}
                  onRefresh={refreshWorkspace}
                  onOpenFile={(f) => openHandle(f.handle)}
                  onOpenRecent={(r) => openHandle(r.handle)}
                  onRemoveRecent={(r) => removeRecent(r.handle).then(() => getRecent().then(setRecent))}
                  onNewBoard={newBoardInFolder}
                  onNewFolder={newFolder}
                  onRename={renameWsFile}
                  onDelete={deleteWsFile}
                />
              </Sidebar.Tab>
              <Sidebar.Tab tab="slides">
                <SlidesTab
                  api={api}
                  order={meta.slides}
                  renderThumb={frameThumb}
                  onReorder={(ids) => setMeta({ ...metaRef.current, slides: ids })}
                  onAdd={addSlide}
                  onPresent={startPresentation}
                />
              </Sidebar.Tab>
              <Sidebar.Tab tab="comments">
                <CommentsTab
                  api={api}
                  comments={meta.comments}
                  activeId={activeComment}
                  author={settings.userName}
                  onAdd={addComment}
                  onReply={(id, text) =>
                    updateComment(id, (c) => ({
                      ...c,
                      replies: [...c.replies, { id: uid(), author: settingsRef.current.userName, text, createdAt: Date.now() }],
                    }))
                  }
                  onToggleResolved={(id) => updateComment(id, (c) => ({ ...c, resolved: !c.resolved }))}
                  onDelete={(id) => updateComment(id, () => null)}
                  onFocus={focusComment}
                />
              </Sidebar.Tab>
              <Sidebar.Tab tab="history">
                <HistoryPanel
                  sceneId={meta.id}
                  version={historyVersion}
                  onSnapshot={takeSnapshot}
                  onPreview={previewSnapshot}
                  onRestore={restoreSnapshot}
                  prompt={(title, initial) => prompt(title, initial)}
                />
              </Sidebar.Tab>
            </Sidebar.Tabs>
          </Sidebar>

          <TTDDialog onTextSubmit={onTextSubmit} />
          <TTDDialogTrigger />
          <DiagramToCodePlugin generate={generateCode} />
        </Excalidraw>

        {!presentation && (
          <PinsLayer
            api={api}
            comments={meta.comments}
            activeId={activeComment}
            onClick={(c) => {
              setActiveComment(c.id);
              apiRef.current?.toggleSidebar({ name: SIDEBAR, tab: "comments", force: true });
            }}
          />
        )}

        {presentation && (
          <Presentation
            count={presentation.frames.length}
            startIndex={presentation.start}
            renderSlide={renderSlide}
            titles={presentation.frames.map((f) => f.name ?? "")}
            dark={theme === "dark"}
            onExit={(last) => {
              const frame = presentation.frames[last];
              setPresentation(null);
              if (frame) {
                requestAnimationFrame(() =>
                  apiRef.current?.scrollToContent(frame, { fitToViewport: true, viewportZoomFactor: 0.9, animate: false }),
                );
              }
            }}
          />
        )}

        {dialog === "settings" && <SettingsDialog settings={settings} onChange={setSettings} onClose={() => setDialog(null)} />}
        {dialog === "share" && <ShareDialog serialized={serializeCurrent} onClose={() => setDialog(null)} />}
        {dialog === "pdf" && api && (
          <PdfDialog
            hasFrames={orderedFrames(api.getSceneElements(), meta.slides).length > 0}
            frameCount={orderedFrames(api.getSceneElements(), meta.slides).length}
            onExport={doExportPdf}
            onClose={() => setDialog(null)}
          />
        )}
        {dialog === "about" && (
          <AboutDialog
            onClose={() => setDialog(null)}
            onInstall={
              installPrompt
                ? () => {
                    installPrompt.prompt();
                    setInstallPrompt(null);
                  }
                : null
            }
          />
        )}
        {preview && (
          <Modal
            title={`${t("history")}: ${new Date(preview.date).toLocaleString()}`}
            onClose={() => {
              URL.revokeObjectURL(preview.url);
              setPreview(null);
            }}
            width={900}
            footer={
              <>
                <button className="mdr-btn" onClick={() => setPreview(null)}>
                  {t("close")}
                </button>
                <button className="mdr-btn mdr-btn--primary" onClick={() => restoreSnapshot(preview.key)}>
                  {t("restore")}
                </button>
              </>
            }
          >
            <div className="mdr-preview">{preview.url && <img src={preview.url} alt="" />}</div>
          </Modal>
        )}
        {promptReq && <PromptDialog req={promptReq} onDone={() => setPromptReq(null)} />}
      </div>
    </I18nContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// Small wrappers that subscribe to scene changes themselves, so the whole app
// doesn't re-render on every pointer move.

function SlidesTab({
  api,
  order,
  renderThumb,
  onReorder,
  onAdd,
  onPresent,
}: {
  api: ExcalidrawImperativeAPI | null;
  order: string[];
  renderThumb: (f: ExcalidrawFrameLikeElement) => Promise<string>;
  onReorder: (ids: string[]) => void;
  onAdd: () => void;
  onPresent: (i: number) => void;
}) {
  const tick = useSceneTick(api, 500);
  const frames = useMemo(
    () => (api ? orderedFrames(api.getSceneElements(), order) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [api, order, tick],
  );
  const version = useMemo(
    () =>
      api
        ? `${sceneSignature(api.getSceneElements())}|${api.getAppState().theme}|${frames.map((f) => f.id).join(",")}`
        : "",
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [api, frames, tick],
  );
  return (
    <SlidesPanel
      frames={frames}
      renderThumb={renderThumb}
      version={version}
      onFocus={(f) => api?.scrollToContent(f, { fitToViewport: true, viewportZoomFactor: 0.9, animate: true })}
      onReorder={onReorder}
      onAdd={onAdd}
      onPresent={onPresent}
    />
  );
}

function CommentsTab(
  props: Omit<React.ComponentProps<typeof CommentsPanel>, "hasSelection"> & { api: ExcalidrawImperativeAPI | null },
) {
  const { api, ...rest } = props;
  useSceneTick(api, 200);
  const st = api?.getAppState();
  const hasSelection = !!st && Object.values(st.selectedElementIds).some(Boolean);
  return <CommentsPanel {...rest} hasSelection={hasSelection} />;
}

function PinsLayer({
  api,
  comments,
  activeId,
  onClick,
}: {
  api: ExcalidrawImperativeAPI | null;
  comments: Comment[];
  activeId: string | null;
  onClick: (c: Comment) => void;
}) {
  useSceneTick(api, 0, true);
  if (!api || !comments.some((c) => !c.resolved)) return null;
  const st = api.getAppState();
  const viewport: Viewport = {
    scrollX: st.scrollX,
    scrollY: st.scrollY,
    zoom: st.zoom,
    offsetLeft: st.offsetLeft,
    offsetTop: st.offsetTop,
  };
  const elements = new Map(api.getSceneElements().map((e) => [e.id, e as ExcalidrawElement]));
  return <CommentPins comments={comments} elements={elements} viewport={viewport} activeId={activeId} onClick={onClick} />;
}

