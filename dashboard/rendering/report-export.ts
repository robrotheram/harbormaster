import styles from "./report-document.css?raw";

export const reportPolicy =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

export function reportSnapshot(article: HTMLElement) {
  const copy = article.cloneNode(true) as HTMLElement;
  copy.querySelectorAll("[data-report-control]").forEach((el) => el.remove());
  return copy;
}

export function reportHTML(title: string, article: HTMLElement) {
  const safeTitle = title
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${reportPolicy}">
<title>${safeTitle}</title>
<style>body{margin:0;background:#fff}${styles}</style>
</head>
<body>${reportSnapshot(article).outerHTML}</body>
</html>
`;
}

export function downloadReport(
  filename: string,
  contents: BlobPart,
  type: string,
) {
  const url = URL.createObjectURL(new Blob([contents], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
