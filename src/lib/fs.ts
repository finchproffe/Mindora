// Local file access. On Chromium browsers (Chrome, Edge, Opera, Brave, Arc) we
// use the File System Access API: open a file once, then every save writes
// straight back into that same file on disk. Elsewhere we fall back to
// <input type=file> for opening and a download for saving.

export const EXT = ".mindora";
export const SCENE_EXTENSIONS = [".mindora", ".excalidraw", ".json"];
const IMAGE_SCENE_EXTENSIONS = [".png", ".svg"];

export const fsSupported =
  typeof window !== "undefined" && typeof window.showOpenFilePicker === "function";
export const dirSupported =
  typeof window !== "undefined" && typeof window.showDirectoryPicker === "function";

const PICKER_TYPES: FilePickerAcceptType[] = [
  {
    description: "Mindora / Excalidraw",
    accept: {
      "application/json": [".mindora", ".excalidraw", ".json"],
    },
  },
  {
    description: "PNG / SVG со сценой",
    accept: { "image/png": [".png"], "image/svg+xml": [".svg"] },
  },
];

export function isSceneFileName(name: string) {
  const lower = name.toLowerCase();
  return SCENE_EXTENSIONS.some((e) => lower.endsWith(e));
}
export function isImportableName(name: string) {
  const lower = name.toLowerCase();
  return isSceneFileName(lower) || IMAGE_SCENE_EXTENSIONS.some((e) => lower.endsWith(e));
}

export function baseName(name: string) {
  return name.replace(/\.(mindora|excalidraw|json|png|svg)$/i, "");
}

export function isAbortError(e: unknown) {
  return e instanceof DOMException && e.name === "AbortError";
}

export async function verifyPermission(
  handle: FileSystemHandle,
  mode: "read" | "readwrite" = "readwrite",
  request = true,
): Promise<boolean> {
  if (!handle.queryPermission) return true;
  try {
    if ((await handle.queryPermission({ mode })) === "granted") return true;
    if (request && handle.requestPermission) {
      return (await handle.requestPermission({ mode })) === "granted";
    }
  } catch {
    /* permission API can throw outside of a user gesture */
  }
  return false;
}

export async function pickFileToOpen(): Promise<{ file: File; handle: FileSystemFileHandle | null }> {
  if (fsSupported) {
    try {
      const [handle] = await window.showOpenFilePicker!({
        id: "mindora-open",
        types: PICKER_TYPES,
        excludeAcceptAllOption: false,
      });
      return { file: await handle.getFile(), handle };
    } catch (e) {
      // inside a sandboxed frame the picker is blocked: fall back to <input type=file>
      if (isAbortError(e)) throw e;
    }
  }
  const file = await new Promise<File>((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = [...SCENE_EXTENSIONS, ...IMAGE_SCENE_EXTENSIONS].join(",");
    input.onchange = () =>
      input.files?.[0] ? resolve(input.files[0]) : reject(new DOMException("", "AbortError"));
    input.oncancel = () => reject(new DOMException("", "AbortError"));
    input.click();
  });
  return { file, handle: null };
}

export async function pickSaveHandle(
  suggestedName: string,
  startIn?: FileSystemHandle,
): Promise<FileSystemFileHandle> {
  return window.showSaveFilePicker!({
    id: "mindora-save",
    ...(startIn ? { startIn } : {}),
    suggestedName: ensureExt(suggestedName),
    types: [{ description: "Mindora", accept: { "application/json": [EXT, ".excalidraw"] } }],
  });
}

export function ensureExt(name: string) {
  return isSceneFileName(name) ? name : `${name}${EXT}`;
}

export async function writeToHandle(handle: FileSystemFileHandle, data: string | Blob) {
  const writable = await handle.createWritable();
  await writable.write(data);
  await writable.close();
}

export function downloadBlob(name: string, data: Blob | string, type = "application/json") {
  const blob = typeof data === "string" ? new Blob([data], { type }) : data;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ---------------------------------------------------------------------------
// Workspace (a local folder full of boards; sub-folders are "collections")

export interface WorkspaceFile {
  kind: "file";
  name: string;
  path: string; // relative path inside the workspace, e.g. "Work/Plan.mindora"
  handle: FileSystemFileHandle;
  parent: FileSystemDirectoryHandle;
  lastModified: number;
  size: number;
}
export interface WorkspaceFolder {
  kind: "folder";
  name: string;
  path: string;
  handle: FileSystemDirectoryHandle;
  parent: FileSystemDirectoryHandle | null;
  children: (WorkspaceFolder | WorkspaceFile)[];
}

export async function pickDirectory() {
  return window.showDirectoryPicker!({ id: "mindora-workspace", mode: "readwrite" });
}

export async function scanDirectory(
  dir: FileSystemDirectoryHandle,
  path = "",
  parent: FileSystemDirectoryHandle | null = null,
  depth = 0,
): Promise<WorkspaceFolder> {
  const folder: WorkspaceFolder = { kind: "folder", name: dir.name, path, handle: dir, parent, children: [] };
  for await (const [name, entry] of dir.entries()) {
    if (name.startsWith(".")) continue;
    const childPath = path ? `${path}/${name}` : name;
    if (entry.kind === "directory") {
      if (depth < 6 && name !== "node_modules") {
        folder.children.push(await scanDirectory(entry as FileSystemDirectoryHandle, childPath, dir, depth + 1));
      }
    } else if (isSceneFileName(name)) {
      const file = await (entry as FileSystemFileHandle).getFile();
      folder.children.push({
        kind: "file",
        name,
        path: childPath,
        handle: entry as FileSystemFileHandle,
        parent: dir,
        lastModified: file.lastModified,
        size: file.size,
      });
    }
  }
  folder.children.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true });
  });
  return folder;
}

export function flattenFiles(folder: WorkspaceFolder): WorkspaceFile[] {
  const out: WorkspaceFile[] = [];
  for (const c of folder.children) {
    if (c.kind === "file") out.push(c);
    else out.push(...flattenFiles(c));
  }
  return out;
}

export async function uniqueName(dir: FileSystemDirectoryHandle, wanted: string) {
  const ext = wanted.match(/\.[^.]+$/)?.[0] ?? "";
  const stem = ext ? wanted.slice(0, -ext.length) : wanted;
  let candidate = wanted;
  for (let i = 2; i < 1000; i++) {
    try {
      await dir.getFileHandle(candidate);
      candidate = `${stem} (${i})${ext}`;
    } catch {
      return candidate;
    }
  }
  return `${stem}-${Date.now()}${ext}`;
}

export async function renameFile(
  parent: FileSystemDirectoryHandle,
  handle: FileSystemFileHandle,
  newName: string,
): Promise<FileSystemFileHandle> {
  if (handle.move) {
    try {
      await handle.move(newName);
      return handle;
    } catch {
      /* fall through to copy + delete */
    }
  }
  const data = await (await handle.getFile()).text();
  const next = await parent.getFileHandle(newName, { create: true });
  await writeToHandle(next, data);
  await parent.removeEntry(handle.name);
  return next;
}

export async function isSameEntry(a: FileSystemHandle | null, b: FileSystemHandle | null) {
  if (!a || !b) return false;
  try {
    return await a.isSameEntry(b);
  } catch {
    return false;
  }
}
