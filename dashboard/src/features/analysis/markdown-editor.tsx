import "./markdown-editor.css";
import { useRef, useState, type ReactNode, type Ref } from "react";
import {
  Bold,
  Code,
  Heading2,
  ImagePlus,
  Italic,
  Link,
  List,
  ListOrdered,
  Quote,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

import { InsertTable } from "./insert-table";
import { InsertImage } from "./insert-image";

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
  project,
  value,
  label = "Findings (Markdown)",
  autoFocus,
  renderFormatting,
  renderInsert,
  disabled,
  onChange,
}: {
  project: string;
  value: string;
  label?: string;
  autoFocus?: boolean;
  renderFormatting: (formatting: ReactNode) => ReactNode;
  renderInsert?: (
    insert: (block: string, inline?: boolean) => void,
  ) => ReactNode;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const [image, setImage] = useState<File | null>();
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

  function insert(block: string, inline?: boolean, select?: string) {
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
    const first = select ? start + inserted.indexOf(select) : caret;
    replace(
      start,
      end,
      inserted,
      first,
      select ? first + select.length : caret,
    );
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
      <span className="mx-0.5 self-stretch border-l" aria-hidden="true" />
      <InsertTable
        disabled={disabled}
        insert={(block) => insert(block, false, "Column 1")}
      />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        title="Insert image"
        aria-label="Insert image"
        disabled={disabled}
        onClick={() => setImage(null)}
      >
        <ImagePlus />
      </Button>
      {renderInsert?.(insert)}
    </div>
  );
  const field = (
    <Textarea
      ref={input}
      aria-label={label}
      autoFocus={autoFocus}
      disabled={disabled}
      onPaste={(event) => {
        const pasted = event.clipboardData.files[0];
        if (pasted?.type.startsWith("image/")) {
          event.preventDefault();
          setImage(pasted);
        }
      }}
      rows={15}
      value={value}
      className="document-markdown font-mono shadow-none focus-visible:ring-0"
      onChange={(event) => onChange(event.target.value)}
    />
  );
  return (
    <>
      {renderFormatting(formatting)}
      {field}
      {image !== undefined && (
        <InsertImage
          project={project}
          initialFile={image}
          close={() => setImage(undefined)}
          insert={(block) => {
            setImage(undefined);
            insert(block);
          }}
        />
      )}
    </>
  );
}

export function DocumentToolbar({
  title,
  target,
  children,
}: {
  title: ReactNode;
  target?: Ref<HTMLDivElement>;
  children?: ReactNode;
}) {
  return (
    <div className="plan-command-bar">
      <div className="plan-page-title">{title}</div>
      <div
        role="group"
        className="plan-toolbar"
        aria-label="Report actions"
        ref={target}
      >
        {children}
      </div>
    </div>
  );
}
