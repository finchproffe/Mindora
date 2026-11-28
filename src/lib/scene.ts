import { loadFromBlob, restore, serializeAsJSON } from "@excalidraw/excalidraw";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types";

export interface CommentReply {
  id: string;
  author: string;
  text: string;
  createdAt: number;
}
export interface Comment {
  id: string;
  elementId: string | null;
  x: number;
  y: number;
  author: string;
  text: string;
  createdAt: number;
  resolved: boolean;
  replies: CommentReply[];
}

/** Extra data Mindora keeps inside the file. Excalidraw ignores it. */
export interface MindoraMeta {
  id: string;
  createdAt: number;
  comments: Comment[];
  /** frame ids in presentation order */
  slides: string[];
}

export interface LoadedScene {
  elements: readonly ExcalidrawElement[];
  appState: Partial<AppState>;
  files: BinaryFiles;
  meta: MindoraMeta;
}

export const uid = () =>
  (crypto.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`).replace(/-/g, "");

export function newMeta(): MindoraMeta {
  return { id: uid(), createdAt: Date.now(), comments: [], slides: [] };
}

function normalizeMeta(raw: unknown): MindoraMeta {
  const m = (raw && typeof raw === "object" ? raw : {}) as Partial<MindoraMeta>;
  return {
    id: typeof m.id === "string" ? m.id : uid(),
    createdAt: typeof m.createdAt === "number" ? m.createdAt : Date.now(),
    comments: Array.isArray(m.comments) ? m.comments : [],
    slides: Array.isArray(m.slides) ? m.slides.filter((s) => typeof s === "string") : [],
  };
}

/**
 * The file format is the standard Excalidraw JSON (`"type": "excalidraw"`), so
 * .mindora files open in Excalidraw and vice versa. Mindora adds a `mindora`
 * key for comments, slide order and the history id.
 */
export function serializeScene(
  elements: readonly ExcalidrawElement[],
  appState: Partial<AppState>,
  files: BinaryFiles,
  meta: MindoraMeta,
): string {
  const base = JSON.parse(serializeAsJSON(elements, appState, files, "local"));
  base.source = "mindora";
  // only keep files that are still referenced by elements
  const used = new Set(
    elements.filter((e) => !e.isDeleted && e.type === "image").map((e) => (e as { fileId?: string }).fileId),
  );
  if (base.files) {
    for (const id of Object.keys(base.files)) if (!used.has(id)) delete base.files[id];
  }
  const elementIds = new Set(elements.filter((e) => !e.isDeleted).map((e) => e.id));
  base.mindora = {
    ...meta,
    slides: meta.slides.filter((s) => elementIds.has(s)),
  } satisfies MindoraMeta;
  return JSON.stringify(base, null, 2);
}

export async function parseSceneBlob(blob: Blob, name = ""): Promise<LoadedScene> {
  const lower = name.toLowerCase();
  const isImage = lower.endsWith(".png") || lower.endsWith(".svg") || blob.type.startsWith("image/");
  if (isImage) {
    const data = await loadFromBlob(blob, null, null);
    return { elements: data.elements, appState: data.appState, files: data.files, meta: newMeta() };
  }
  const text = await blob.text();
  return parseSceneText(text);
}

export function parseSceneText(text: string): LoadedScene {
  let data: any;
  try {
    data = text.trim() ? JSON.parse(text) : { type: "excalidraw", elements: [] };
  } catch {
    throw new Error("INVALID_FILE");
  }
  if (data?.type !== "excalidraw" && !Array.isArray(data?.elements)) {
    throw new Error("INVALID_FILE");
  }
  const restored = restore(
    { elements: data.elements ?? [], appState: data.appState ?? {}, files: data.files ?? {} },
    null,
    null,
    { repairBindings: true },
  );
  return {
    elements: restored.elements,
    appState: restored.appState,
    files: restored.files,
    meta: normalizeMeta(data.mindora),
  };
}

/** Merge two element lists: for each id keep the newest version. */
export function mergeElements(
  local: readonly ExcalidrawElement[],
  remote: readonly ExcalidrawElement[],
): ExcalidrawElement[] {
  const byId = new Map<string, ExcalidrawElement>();
  for (const el of local) byId.set(el.id, el);
  for (const el of remote) {
    const mine = byId.get(el.id);
    if (
      !mine ||
      el.version > mine.version ||
      (el.version === mine.version && el.versionNonce < mine.versionNonce)
    ) {
      byId.set(el.id, el);
    }
  }
  // keep stacking order: remote order first, then local-only elements
  const order: string[] = [];
  const seen = new Set<string>();
  for (const el of [...remote, ...local]) {
    if (!seen.has(el.id)) {
      seen.add(el.id);
      order.push(el.id);
    }
  }
  return order.map((id) => byId.get(id)!).sort((a, b) =>
    (a.index ?? "") < (b.index ?? "") ? -1 : (a.index ?? "") > (b.index ?? "") ? 1 : 0,
  );
}

export function mergeMeta(local: MindoraMeta, remote: MindoraMeta): MindoraMeta {
  const comments = new Map<string, Comment>();
  for (const c of local.comments) comments.set(c.id, c);
  for (const c of remote.comments) {
    const mine = comments.get(c.id);
    if (!mine) comments.set(c.id, c);
    else {
      const replies = new Map<string, CommentReply>();
      for (const r of [...mine.replies, ...c.replies]) replies.set(r.id, r);
      comments.set(c.id, {
        ...mine,
        resolved: mine.resolved || c.resolved,
        replies: [...replies.values()].sort((a, b) => a.createdAt - b.createdAt),
      });
    }
  }
  return {
    ...local,
    comments: [...comments.values()].sort((a, b) => a.createdAt - b.createdAt),
    slides: local.slides.length ? local.slides : remote.slides,
  };
}

export function sceneSignature(elements: readonly ExcalidrawElement[]) {
  let h = 0;
  for (const el of elements) h = (h * 31 + el.version + el.versionNonce) | 0;
  return `${elements.length}:${h}`;
}
