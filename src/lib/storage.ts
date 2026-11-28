import { createStore, del, get, keys, set } from "idb-keyval";
import { compressToUTF16, decompressFromUTF16 } from "lz-string";

// Everything here is stored in the browser (IndexedDB) on this computer only.
const appStore = createStore("mindora", "app");
const historyStore = createStore("mindora-history", "snapshots");
const thumbStore = createStore("mindora-thumbs", "thumbs");

export type Lang = "ru" | "en";
export interface Settings {
  lang: Lang;
  userName: string;
  autosave: boolean;
  watchFile: boolean;
  historyIntervalMin: number;
  aiKey: string;
  aiModel: string;
}

export const DEFAULT_MODEL = "claude-opus-5-5";

export const defaultSettings = (): Settings => ({
  lang: navigator.language?.toLowerCase().startsWith("ru") ? "ru" : "en",
  userName: "",
  autosave: true,
  watchFile: true,
  historyIntervalMin: 5,
  aiKey: "",
  aiModel: DEFAULT_MODEL,
});

const SETTINGS_KEY = "mindora:settings";
export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) return { ...defaultSettings(), ...JSON.parse(raw) };
  } catch {
    /* ignore */
  }
  return defaultSettings();
}
export function saveSettings(s: Settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------
// Draft (crash recovery) — the current board is mirrored here continuously so a
// closed tab never loses work, even before it was saved to a file.

export interface Draft {
  data: string; // serialized scene
  name: string;
  handle: FileSystemFileHandle | null;
  dirty: boolean;
  savedAt: number;
}
export const saveDraft = (d: Draft) => set("draft", d, appStore).catch(() => {});
export const loadDraft = () => get<Draft>("draft", appStore).catch(() => undefined);
export const clearDraft = () => del("draft", appStore).catch(() => {});

// ---------------------------------------------------------------------------
// Recent files and the workspace folder (handles can be persisted in IndexedDB)

export interface RecentFile {
  name: string;
  handle: FileSystemFileHandle;
  openedAt: number;
}
export async function getRecent(): Promise<RecentFile[]> {
  return (await get<RecentFile[]>("recent", appStore).catch(() => undefined)) ?? [];
}
export async function pushRecent(handle: FileSystemFileHandle) {
  const list = await getRecent();
  const filtered: RecentFile[] = [];
  for (const r of list) {
    let same = false;
    try {
      same = await r.handle.isSameEntry(handle);
    } catch {
      /* stale handle */
    }
    if (!same) filtered.push(r);
  }
  const next = [{ name: handle.name, handle, openedAt: Date.now() }, ...filtered].slice(0, 15);
  await set("recent", next, appStore).catch(() => {});
}
export async function removeRecent(handle: FileSystemFileHandle) {
  const list = await getRecent();
  await set("recent", list.filter((r) => r.handle !== handle), appStore).catch(() => {});
}

export const saveWorkspaceHandle = (h: FileSystemDirectoryHandle | null) =>
  (h ? set("workspace", h, appStore) : del("workspace", appStore)).catch(() => {});
export const loadWorkspaceHandle = () =>
  get<FileSystemDirectoryHandle>("workspace", appStore).catch(() => undefined);

// ---------------------------------------------------------------------------
// Library (shape templates)

export const loadLibrary = () => get<unknown>("library", appStore).catch(() => undefined);
export const saveLibrary = (items: unknown) => set("library", items, appStore);

// ---------------------------------------------------------------------------
// Version history

export interface Snapshot {
  key: string;
  sceneId: string;
  name: string;
  createdAt: number;
  elementCount: number;
  label: string;
  data: string; // compressed serialized scene
}
const MAX_SNAPSHOTS = 100;

export async function addSnapshot(
  sceneId: string,
  name: string,
  serialized: string,
  elementCount: number,
  label = "",
) {
  const createdAt = Date.now();
  const key = `${sceneId}:${createdAt}`;
  const snap: Snapshot = {
    key,
    sceneId,
    name,
    createdAt,
    elementCount,
    label,
    data: compressToUTF16(serialized),
  };
  await set(key, snap, historyStore);
  // prune
  const all = (await keys(historyStore)).map(String).filter((k) => k.startsWith(`${sceneId}:`)).sort();
  const excess = all.length - MAX_SNAPSHOTS;
  for (let i = 0; i < excess; i++) await del(all[i], historyStore);
  return snap;
}

export async function listSnapshots(sceneId: string): Promise<Omit<Snapshot, "data">[]> {
  const all = (await keys(historyStore)).map(String).filter((k) => k.startsWith(`${sceneId}:`));
  const snaps = await Promise.all(all.map((k) => get<Snapshot>(k, historyStore)));
  return snaps
    .filter((s): s is Snapshot => !!s)
    .map(({ data: _data, ...rest }) => rest)
    .sort((a, b) => b.createdAt - a.createdAt);
}

export async function readSnapshot(key: string): Promise<string | null> {
  const s = await get<Snapshot>(key, historyStore);
  return s ? decompressFromUTF16(s.data) : null;
}
export async function renameSnapshot(key: string, label: string) {
  const s = await get<Snapshot>(key, historyStore);
  if (s) await set(key, { ...s, label }, historyStore);
}
export const deleteSnapshot = (key: string) => del(key, historyStore);

// ---------------------------------------------------------------------------
// Thumbnails for the workspace dashboard

export const getThumb = (key: string) => get<string>(key, thumbStore).catch(() => undefined);
export const setThumb = (key: string, svg: string) => set(key, svg, thumbStore).catch(() => {});
