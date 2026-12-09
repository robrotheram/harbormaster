import { useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

export function ReportSnippets({
  label,
  items,
}: {
  label: string;
  items: { id: string; title: string; snippet: string; content: ReactNode }[];
}) {
  const [status, setStatus] = useState<{
    id: string;
    message: string;
    snippet?: string;
  }>();
  return (
    <>
      <ul aria-label={label} className="divide-y rounded-md border">
        {items.map(({ id, title, snippet, content }) => (
          <li key={id} className="flex items-center gap-2 py-1.5 pr-1.5 pl-3">
            {content}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`Copy Markdown for ${title}`}
              title="Copy Markdown"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(snippet);
                  setStatus({ id, message: `Copied Markdown for ${title}.` });
                } catch {
                  setStatus({
                    id,
                    message: "Select and copy this snippet.",
                    snippet,
                  });
                }
              }}
            >
              {status?.id === id && !status.snippet ? <Check /> : <Copy />}
            </Button>
          </li>
        ))}
      </ul>
      <p role="status" className="text-xs text-muted-foreground">
        {status?.message}
      </p>
      {status?.snippet && (
        <Textarea
          aria-label="Markdown snippet"
          readOnly
          rows={3}
          value={status.snippet}
          onFocus={(event) => event.target.select()}
        />
      )}
    </>
  );
}
