import { useState } from "react";
import { Popover } from "radix-ui";
import { FileText, SmilePlus, Workflow, X } from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useFullscreenPortal } from "@/shared/fullscreen";
import { isPageIcon } from "./wiki-tree";

const choices = [
  ["🚀", "Rocket"],
  ["💡", "Light bulb"],
  ["⭐", "Star"],
  ["🔥", "Fire"],
  ["🎯", "Target"],
  ["🎉", "Party popper"],
  ["✨", "Sparkles"],
  ["📚", "Books"],
  ["📝", "Memo"],
  ["📌", "Pin"],
  ["📆", "Calendar"],
  ["✅", "Check mark"],
  ["📊", "Chart"],
  ["🔍", "Search"],
  ["⚓", "Anchor"],
  ["⛵", "Sailboat"],
  ["🧭", "Compass"],
  ["🌊", "Wave"],
  ["🏝️", "Island"],
  ["🐳", "Whale"],
  ["🐙", "Octopus"],
  ["🛠️", "Tools"],
  ["⚙️", "Gear"],
  ["🧪", "Test tube"],
  ["🐛", "Bug"],
  ["🔒", "Lock"],
  ["💻", "Laptop"],
  ["🤖", "Robot"],
  ["🌱", "Seedling"],
  ["🌈", "Rainbow"],
  ["🍕", "Pizza"],
  ["☕", "Coffee"],
  ["😎", "Sunglasses"],
  ["❤️", "Heart"],
  ["🦄", "Unicorn"],
];

export function PageIcon({
  icon,
  diagram,
}: {
  icon?: string;
  diagram?: string;
}) {
  if (diagram)
    return <Workflow className="size-4 shrink-0" aria-hidden="true" />;
  return icon ? (
    <span aria-hidden="true" className="wiki-emoji">
      {icon}
    </span>
  ) : (
    <FileText className="size-4 shrink-0" />
  );
}

export function PageIconPicker({
  icon,
  disabled,
  choose,
  creating = false,
}: {
  icon: string;
  disabled: boolean;
  choose: (icon: string) => void;
  creating?: boolean;
}) {
  const portal = useFullscreenPortal();
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState("");
  const label = icon ? "Change page icon" : "Add page icon";
  function select(value: string) {
    setOpen(false);
    if (!disabled && value !== icon) choose(value);
  }
  return (
    <Popover.Root
      open={open}
      onOpenChange={(value) => {
        setCustom("");
        setOpen(value);
      }}
    >
      <Popover.Trigger asChild>
        <TooltipButton
          variant={creating ? "outline" : "ghost"}
          size={creating ? "icon" : "icon-sm"}
          aria-label={label}
          disabled={disabled}
          className="wiki-icon-trigger"
        >
          {creating && !icon ? (
            <SmilePlus aria-hidden="true" />
          ) : (
            <PageIcon icon={icon} />
          )}
        </TooltipButton>
      </Popover.Trigger>
      <Popover.Portal container={portal}>
        <Popover.Content
          className="wiki-icon-popover"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          aria-label="Page icon"
        >
          <div className="flex items-center justify-between">
            <strong>Page icon</strong>
            {icon && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => select("")}
              >
                <X />
                Remove icon
              </Button>
            )}
          </div>
          <div className="wiki-icon-grid">
            {choices.map(([emoji, name]) => (
              <Button
                variant="ghost"
                size="icon"
                className="size-auto"
                key={emoji}
                type="button"
                title={name}
                aria-label={name}
                aria-pressed={emoji === icon}
                onClick={() => select(emoji)}
              >
                {emoji}
              </Button>
            ))}
          </div>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (isPageIcon(custom)) select(custom);
            }}
          >
            <Input
              aria-label="Custom emoji"
              placeholder="Paste one emoji"
              value={custom}
              maxLength={48}
              onChange={(e) => setCustom(e.target.value.trim())}
              aria-invalid={!!custom && !isPageIcon(custom)}
            />
            <Button type="submit" disabled={!isPageIcon(custom)}>
              Use
            </Button>
          </form>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
