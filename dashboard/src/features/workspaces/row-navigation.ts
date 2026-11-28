import type { MouseEvent } from "react";

export function openWorkerRow(event: MouseEvent<HTMLTableRowElement>) {
  const target = event.target;
  if (
    !(target instanceof Element) ||
    !event.currentTarget.contains(target) ||
    target.closest("a,button,input,label,[role=button]") ||
    window.getSelection()?.toString()
  )
    return;
  const link = event.currentTarget.querySelector<HTMLAnchorElement>(
    "a[data-worker-link]",
  );
  if (event.metaKey || event.ctrlKey || event.shiftKey) {
    if (link) window.open(link.href, "_blank", "noopener");
  } else {
    link?.click();
  }
}
