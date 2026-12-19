const imageTypes = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["avif", "image/avif"],
  ["bmp", "image/bmp"],
  ["ico", "image/x-icon"],
  ["svg", "image/svg+xml"],
]);

export function imageFileType(path: string) {
  return imageTypes.get(path.split(".").at(-1)?.toLowerCase() ?? "");
}

export function decodeFilePreview(bytes: Uint8Array<ArrayBuffer>) {
  let text: string | null = null;
  if (!bytes.includes(0)) {
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      // Binary files are still available for download.
    }
  }
  return {
    text,
    blob: new Blob([bytes], { type: "application/octet-stream" }),
  };
}

export function base64Bytes(content: string) {
  const binary = atob(content);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function decodeBase64File(content: string) {
  return decodeFilePreview(base64Bytes(content));
}

// Prefer whole lines and keep a single minified line from filling the renderer.
function sectionEnd(text: string, start: number) {
  let end = Math.min(start + 128 * 1024, text.length);
  if (end < text.length && /[\uDC00-\uDFFF]/.test(text[end])) end--;
  const part = text.slice(start, end);
  let cursor = 0;
  for (let line = 0; line < 2000; line++) {
    const newline = part.indexOf("\n", cursor);
    if (newline < 0) {
      return cursor && end < text.length ? start + cursor : end;
    }
    cursor = newline + 1;
  }
  return start + cursor;
}

export function previewExcerpt(text: string) {
  return text.slice(0, sectionEnd(text, 0));
}

export function sourceSectionEnds(text: string) {
  const ends: number[] = [];
  for (let start = 0; start < text.length;) {
    start = sectionEnd(text, start);
    ends.push(start);
  }
  return ends;
}

export async function readFilePreview(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal, cache: "no-store" });
  if (response.status === 409)
    throw new Error("The branch moved. Browse the branch again to continue.");
  if (response.status === 413)
    throw new Error("Repository files up to 16 MiB can be opened here.");
  if (!response.ok) throw new Error("The file could not be opened.");
  return decodeFilePreview(new Uint8Array(await response.arrayBuffer()));
}
