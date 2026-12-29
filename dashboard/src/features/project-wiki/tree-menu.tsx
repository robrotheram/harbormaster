import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ContextMenu } from "radix-ui";
import {
  FilePlus,
  FolderInput,
  FolderPlus,
  Trash2,
  Workflow,
} from "lucide-react";
import { useFullscreenPortal } from "@/shared/fullscreen";
import type { Dialog } from "./organize-dialog";
import type { wikiTree } from "./wiki-tree";

const focusable = "[data-folder], .wiki-leaf > a";

function navigateTree(event: KeyboardEvent<HTMLDivElement>) {
  const item = event.target as HTMLElement;
  if (
    !item.matches(focusable) ||
    event.altKey ||
    event.metaKey ||
    event.ctrlKey
  )
    return;
  if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
    event.preventDefault();
    const box = item.getBoundingClientRect();
    item.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: box.left + 24,
        clientY: box.bottom,
      }),
    );
    return;
  }
  if (
    ![
      "ArrowDown",
      "ArrowUp",
      "ArrowRight",
      "ArrowLeft",
      "Home",
      "End",
    ].includes(event.key)
  )
    return;
  event.preventDefault();
  const rows = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>(focusable),
  );
  const index = rows.indexOf(item);
  const expanded = item.getAttribute("aria-expanded");
  const li = item.closest("li");
  switch (event.key) {
    case "Home":
      rows[0]?.focus();
      break;
    case "End":
      rows.at(-1)?.focus();
      break;
    case "ArrowDown":
      rows[index + 1]?.focus();
      break;
    case "ArrowUp":
      rows[index - 1]?.focus();
      break;
    case "ArrowRight":
      if (expanded === "false") item.click();
      else if (expanded === "true")
        li?.querySelector<HTMLElement>(
          ":scope > ul > li > .wiki-row > :is([data-folder],a)",
        )?.focus();
      break;
    case "ArrowLeft":
      if (expanded === "true" && item.getAttribute("aria-disabled") !== "true")
        item.click();
      else
        li?.parentElement
          ?.closest("li")
          ?.querySelector<HTMLElement>("[data-folder]")
          ?.focus();
  }
}

export function TreeMenu({
  children,
  tree,
  disabled,
  newFolder,
  newPage,
  newDiagram,
  open,
}: {
  children: ReactNode;
  tree: ReturnType<typeof wikiTree>;
  disabled: boolean;
  newFolder: (parent: string) => void;
  newPage: (parent: string) => void;
  newDiagram?: (parent: string) => void;
  open: (dialog: Dialog) => void;
}) {
  const portal = useFullscreenPortal();
  // Let the destination take focus after the menu releases its focus scope.
  const action = useRef<(() => void) | null>(null);
  function select(run: () => void) {
    return () => {
      action.current = run;
    };
  }
  const [target, setTarget] = useState<{ parent: string; page?: string }>({
    parent: "docs",
  });
  function capture(element: Element) {
    const row = element.closest<HTMLElement>("[data-parent]");
    setTarget({
      parent: row?.dataset.parent ?? "docs",
      page: row?.dataset.page,
    });
  }
  const folder = tree.nodes.get(target.parent);
  const canRemove =
    folder &&
    !target.page &&
    folder.path !== "docs" &&
    !folder.count &&
    !folder.children.size;
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger
        asChild
        disabled={disabled}
        onContextMenu={(e) => capture(e.target as Element)}
        onPointerDown={(e) => {
          if (e.pointerType !== "mouse") capture(e.target as Element);
        }}
      >
        <div className="wiki-browser" onKeyDown={navigateTree}>
          {children}
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Portal container={portal}>
        <ContextMenu.Content
          className="wiki-context"
          collisionPadding={8}
          onCloseAutoFocus={(event) => {
            const run = action.current;
            if (!run) return;
            action.current = null;
            event.preventDefault();
            run();
          }}
          aria-label="Wiki actions"
        >
          <ContextMenu.Label title={target.parent.slice(5)}>
            {target.parent === "docs"
              ? "Pages"
              : target.parent.slice(5).split("/").join(" / ")}
          </ContextMenu.Label>
          <ContextMenu.Item onSelect={select(() => newFolder(target.parent))}>
            <FolderPlus />
            New folder
          </ContextMenu.Item>
          <ContextMenu.Item onSelect={select(() => newPage(target.parent))}>
            <FilePlus />
            New page
          </ContextMenu.Item>
          <ContextMenu.Item
            disabled={!newDiagram}
            onSelect={select(() => newDiagram?.(target.parent))}
          >
            <Workflow />
            New diagram
          </ContextMenu.Item>
          {(target.page || canRemove) && <ContextMenu.Separator />}
          {target.page && (
            <ContextMenu.Item
              onSelect={select(() =>
                open({ kind: "move", path: target.page! }),
              )}
            >
              <FolderInput />
              Move page…
            </ContextMenu.Item>
          )}
          {canRemove && (
            <ContextMenu.Item
              className="text-destructive"
              onSelect={select(() =>
                open({ kind: "remove", path: target.parent }),
              )}
            >
              <Trash2 />
              Remove folder…
            </ContextMenu.Item>
          )}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
