import { exportToCanvas, exportToSvg } from "@excalidraw/excalidraw";
import type { ExcalidrawElement, ExcalidrawFrameLikeElement } from "@excalidraw/excalidraw/element/types";
import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types";

export function getFrames(elements: readonly ExcalidrawElement[]): ExcalidrawFrameLikeElement[] {
  return elements.filter(
    (e) => !e.isDeleted && (e.type === "frame" || e.type === "magicframe"),
  ) as ExcalidrawFrameLikeElement[];
}

/** Frames in presentation order: explicit order first, then top-to-bottom, left-to-right. */
export function orderedFrames(elements: readonly ExcalidrawElement[], order: string[]) {
  const frames = getFrames(elements);
  const pos = new Map(order.map((id, i) => [id, i]));
  return [...frames].sort((a, b) => {
    const pa = pos.get(a.id);
    const pb = pos.get(b.id);
    if (pa !== undefined && pb !== undefined) return pa - pb;
    if (pa !== undefined) return -1;
    if (pb !== undefined) return 1;
    const rowA = Math.round(a.y / 200);
    const rowB = Math.round(b.y / 200);
    return rowA !== rowB ? rowA - rowB : a.x - b.x;
  });
}

export function frameChildren(elements: readonly ExcalidrawElement[], frame: ExcalidrawFrameLikeElement) {
  return elements.filter((e) => !e.isDeleted && (e.frameId === frame.id || e.id === frame.id));
}

interface RenderOpts {
  elements: readonly ExcalidrawElement[];
  appState: AppState;
  files: BinaryFiles;
  frame?: ExcalidrawFrameLikeElement | null;
  dark?: boolean;
  background?: boolean;
  scale?: number;
}

function exportAppState(o: RenderOpts) {
  return {
    ...o.appState,
    exportBackground: o.background ?? true,
    exportWithDarkMode: o.dark ?? false,
    viewBackgroundColor: o.appState.viewBackgroundColor,
    frameRendering: { enabled: true, name: false, outline: false, clip: true },
  };
}

export async function renderCanvas(o: RenderOpts) {
  const elements = o.frame ? frameChildren(o.elements, o.frame) : o.elements.filter((e) => !e.isDeleted);
  const scale = o.scale ?? 2;
  return exportToCanvas({
    elements,
    appState: exportAppState(o),
    files: o.files,
    exportPadding: o.frame ? 0 : 24,
    exportingFrame: o.frame ?? null,
    getDimensions: (w: number, h: number) => {
      // keep big boards inside the canvas size limit of browsers
      const s = Math.min(scale, 8000 / Math.max(w, h));
      return { width: w * s, height: h * s, scale: s };
    },
  });
}

export async function renderSvg(o: RenderOpts & { inlineFonts?: boolean }) {
  const elements = o.frame ? frameChildren(o.elements, o.frame) : o.elements.filter((e) => !e.isDeleted);
  return exportToSvg({
    elements,
    appState: exportAppState(o),
    files: o.files,
    exportPadding: o.frame ? 0 : 24,
    exportingFrame: o.frame ?? null,
    skipInliningFonts: o.inlineFonts === false ? true : undefined,
  });
}

/** Export every frame as a PDF page (or the whole board when there are no frames). */
export async function exportPdf(
  o: RenderOpts & { order: string[]; onProgress?: (done: number, total: number) => void },
): Promise<Blob> {
  const { jsPDF } = await import("jspdf");
  const frames = orderedFrames(o.elements, o.order);
  const targets: (ExcalidrawFrameLikeElement | null)[] = frames.length ? frames : [null];
  let pdf: InstanceType<typeof jsPDF> | null = null;
  for (let i = 0; i < targets.length; i++) {
    const canvas = await renderCanvas({ ...o, frame: targets[i], scale: o.scale ?? 2 });
    // page size in points, max 1600pt on the long side
    const ratio = canvas.width / canvas.height;
    const w = ratio >= 1 ? 1600 : 1600 * ratio;
    const h = ratio >= 1 ? 1600 / ratio : 1600;
    const orientation = w >= h ? "landscape" : "portrait";
    if (!pdf) pdf = new jsPDF({ orientation, unit: "pt", format: [w, h], compress: true });
    else pdf.addPage([w, h], orientation);
    pdf.addImage(canvas.toDataURL("image/png"), "PNG", 0, 0, w, h, undefined, "FAST");
    o.onProgress?.(i + 1, targets.length);
  }
  return pdf!.output("blob");
}

export async function makeThumbnail(
  elements: readonly ExcalidrawElement[],
  appState: Partial<AppState>,
  files: BinaryFiles,
  dark = false,
): Promise<string> {
  const visible = elements.filter((e) => !e.isDeleted);
  if (!visible.length) return "";
  const svg = await exportToSvg({
    elements: visible,
    appState: {
      ...appState,
      exportBackground: true,
      exportWithDarkMode: dark,
      viewBackgroundColor: appState.viewBackgroundColor ?? "#ffffff",
    },
    files,
    exportPadding: 16,
    skipInliningFonts: true,
  });
  svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
  return svg.outerHTML;
}
