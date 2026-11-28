import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from "lz-string";

// Serverless sharing: the whole board is compressed into the link itself
// (after the #, so it is never sent to any server, not even GitHub Pages).

export function buildShareLink(serialized: string, readonly: boolean) {
  const payload = compressToEncodedURIComponent(serialized);
  const url = new URL(window.location.href);
  url.search = "";
  url.hash = `${readonly ? "view" : "scene"}=${payload}`;
  return url.toString();
}

export function readShareLink(): { data: string; readonly: boolean } | null {
  const hash = window.location.hash.slice(1);
  const m = hash.match(/^(view|scene)=(.+)$/);
  if (!m) return null;
  const data = decompressFromEncodedURIComponent(m[2]);
  if (!data) return null;
  return { data, readonly: m[1] === "view" };
}

export function clearShareHash() {
  history.replaceState(null, "", window.location.pathname + window.location.search);
}
