import { useId, useRef, type ReactNode } from "react";
import {
  Bold,
  Code,
  Heading2,
  Italic,
  Link,
  List,
  ListOrdered,
  Quote,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

const inlineFormats = [
  {
    label: "Bold",
    Icon: Bold,
    before: "**",
    after: "**",
    placeholder: "bold text",
  },
  {
    label: "Italic",
    Icon: Italic,
    before: "*",
    after: "*",
    placeholder: "italic text",
  },
  {
    label: "Link",
    Icon: Link,
    before: "[",
    after: "](https://example.com)",
    placeholder: "link text",
  },
  {
    label: "Inline code",
    Icon: Code,
    before: "`",
    after: "`",
    placeholder: "code",
  },
];
const lineFormats = [
  {
    label: "Heading",
    Icon: Heading2,
    prefix: () => "## ",
    placeholder: "Heading",
  },
  {
    label: "Bulleted list",
    Icon: List,
    prefix: () => "- ",
    placeholder: "List item",
  },
  {
    label: "Numbered list",
    Icon: ListOrdered,
    prefix: (index: number) => `${index + 1}. `,
    placeholder: "List item",
  },
  { label: "Quote", Icon: Quote, prefix: () => "> ", placeholder: "Quote" },
];

export function MarkdownEditor({
  value,
  label = "Findings (Markdown)",
  renderFormatting,
  renderInsert,
  disabled,
  onChange,
}: {
  value: string;
  label?: string;
  renderFormatting?: (formatting: ReactNode) => ReactNode;
  renderInsert?: (
    insert: (block: string, inline?: boolean) => void,
  ) => ReactNode;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const input = useRef<HTMLTextAreaElement>(null);

  function replace(
    start: number,
    end: number,
    inserted: string,
    selectionStart: number,
    selectionEnd: number,
  ) {
    onChange(value.slice(0, start) + inserted + value.slice(end));
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(selectionStart, selectionEnd);
    });
  }

  const formatting = (
    <div
      role="group"
      aria-label="Markdown formatting"
      className="flex flex-wrap gap-1 border-b bg-muted/50 p-1"
    >
      {lineFormats.map(({ label, Icon, prefix, placeholder }) => (
        <Button
          key={label}
          type="button"
          disabled={disabled}
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          title={label}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            const { selectionStart, selectionEnd } = input.current!;
            const start = selectionStart
              ? value.lastIndexOf("\n", selectionStart - 1) + 1
              : 0;
            const newline = value.indexOf(
              "\n",
              Math.max(selectionStart, selectionEnd - 1),
            );
            const end = newline < 0 ? value.length : newline;
            const lines = (value.slice(start, end) || placeholder).split("\n");
            const inserted = lines
              .map((line, index) => prefix(index) + line)
              .join("\n");
            replace(
              start,
              end,
              inserted,
              start + prefix(0).length,
              start + inserted.length,
            );
          }}
        >
          <Icon />
        </Button>
      ))}
      <span className="mx-0.5 self-stretch border-l" aria-hidden="true" />
      {inlineFormats.map(({ label, Icon, before, after, placeholder }) => (
        <Button
          key={label}
          type="button"
          disabled={disabled}
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          title={label}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            const { selectionStart: start, selectionEnd: end } = input.current!;
            const selected = value.slice(start, end) || placeholder;
            const textStart = start + before.length;
            replace(
              start,
              end,
              before + selected + after,
              textStart,
              textStart + selected.length,
            );
          }}
        >
          <Icon />
        </Button>
      ))}
      {renderInsert?.((block, inline) => {
        const field = input.current;
        if (!field || disabled) return;
        const start = field.selectionStart,
          end = field.selectionEnd;
        if (inline) {
          const caret = start + block.length;
          replace(start, end, block, caret, caret);
          return;
        }
        const before = value.slice(0, start),
          after = value.slice(end);
        const prefix =
          !before || before.endsWith("\n\n")
            ? ""
            : before.endsWith("\n")
              ? "\n"
              : "\n\n";
        const suffix = after.startsWith("\n\n")
          ? ""
          : after.startsWith("\n")
            ? "\n"
            : "\n\n";
        const inserted = prefix + block + suffix;
        const caret = start + prefix.length + block.length + 2;
        replace(start, end, inserted, caret, caret);
      })}
    </div>
  );
  const field = (
    <Textarea
      id={id}
      ref={input}
      aria-label={renderFormatting ? label : undefined}
      autoFocus={!!renderFormatting}
      disabled={disabled}
      rows={15}
      value={value}
      className="min-h-64 resize-y rounded-none border-0 px-3 py-3 font-mono text-sm leading-6 shadow-none focus-visible:ring-0"
      onChange={(event) => onChange(event.target.value)}
    />
  );
  if (renderFormatting)
    return (
      <>
        {renderFormatting(formatting)}
        {field}
      </>
    );
  return (
    <div className="grid gap-2">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <div className="overflow-hidden rounded-md border border-input focus-within:border-ring">
        {formatting}
        {field}
      </div>
    </div>
  );
}
