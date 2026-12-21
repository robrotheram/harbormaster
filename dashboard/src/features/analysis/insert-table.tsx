import { TooltipButton } from "@/shared/tooltip-button";
import { useRef, useState } from "react";
import { Table2 } from "lucide-react";
import { Popover } from "radix-ui";
import { Button } from "@/components/ui/button";
import { useFullscreenPortal } from "@/shared/fullscreen";

const width = 8,
  height = 6;
function table(columns: number, rows: number) {
  const row = (cell: (column: number) => string) =>
    "| " +
    Array.from({ length: columns }, (_, index) => cell(index + 1)).join(" | ") +
    " |";
  return [
    row((n) => "Column " + n),
    row(() => "---"),
    ...Array(rows).fill(row(() => " ")),
  ].join("\n");
}

export function InsertTable({
  insert,
  disabled,
}: {
  insert: (text: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [size, setSize] = useState(0);
  const inserted = useRef(false);
  const portal = useFullscreenPortal();
  const columns = (size % width) + 1,
    rows = Math.floor(size / width) + 1;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <TooltipButton
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Insert table"
          disabled={disabled}
        >
          <Table2 />
        </TooltipButton>
      </Popover.Trigger>
      <Popover.Portal container={portal}>
        <Popover.Content
          align="start"
          sideOffset={6}
          collisionPadding={8}
          aria-label="Table size"
          className="z-50 rounded-md border bg-popover p-3 text-sm text-popover-foreground shadow-md"
          onCloseAutoFocus={(event) => {
            if (inserted.current) event.preventDefault();
            inserted.current = false;
          }}
        >
          <div className="mb-2 flex items-center justify-between">
            <span className="font-medium">Insert table</span>
            <span className="text-muted-foreground tabular-nums">
              {columns} × {rows}
            </span>
          </div>
          <div className="grid grid-cols-8">
            {Array.from({ length: width * height }, (_, index) => {
              const x = (index % width) + 1,
                y = Math.floor(index / width) + 1;
              return (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  type="button"
                  key={index}
                  tabIndex={size === index ? 0 : -1}
                  aria-label={`${x} column${x === 1 ? "" : "s"}, ${y} row${y === 1 ? "" : "s"}`}
                  className="group size-7 cursor-pointer p-0.5"
                  onFocus={() => setSize(index)}
                  onPointerEnter={() => setSize(index)}
                  onKeyDown={(event) => {
                    const delta = (
                      {
                        ArrowUp: -width,
                        ArrowDown: width,
                        ArrowLeft: x > 1 ? -1 : 0,
                        ArrowRight: x < width ? 1 : 0,
                      } as Record<string, number>
                    )[event.key];
                    if (delta === undefined) return;
                    event.preventDefault();
                    const target =
                      event.currentTarget.parentElement?.children[
                        index + delta
                      ];
                    if (target instanceof HTMLElement) target.focus();
                  }}
                  onClick={() => {
                    inserted.current = true;
                    setOpen(false);
                    insert(table(x, y));
                  }}
                >
                  <span
                    className={
                      "block size-full rounded-xs border group-focus-visible:ring-2 group-focus-visible:ring-ring " +
                      (x <= columns && y <= rows
                        ? "border-primary bg-primary/20"
                        : "bg-muted/50")
                    }
                  />
                </Button>
              );
            })}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            A header row is added above.
          </p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
