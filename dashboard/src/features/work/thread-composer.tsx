import type { ComponentProps, ReactNode } from "react";
import { ArrowUp, Loader2 } from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { Textarea } from "@/components/ui/textarea";
import { Form } from "@/shared/components";
import { useMediaQuery } from "@/shared/use-media-query";
import type { ThreadVoice } from "../voice/thread-voice";
import { composerKeyDown } from "./composer-keydown";

export function useMessagePlaceholder(placeholder?: string, draft = false) {
  const phone = useMediaQuery("(width < 40rem)");
  if (phone) return draft ? "Draft…" : "Message…";
  return placeholder;
}

export function ThreadComposer({
  voice,
  label,
  field,
  canSend,
  onSend,
  sending,
  sendLabel = "Send",
  controls,
  beforeField,
  attachment,
  alternateAction,
  children,
}: {
  voice: ThreadVoice;
  label: string;
  field: ComponentProps<typeof Textarea> & { id: string };
  canSend: boolean;
  onSend: () => void;
  sending?: boolean;
  sendLabel?: string;
  controls: ReactNode;
  beforeField?: ReactNode;
  attachment?: ReactNode;
  alternateAction?: ReactNode;
  children?: ReactNode;
}) {
  const placeholder = useMessagePlaceholder(
    field.placeholder,
    !!alternateAction,
  );
  const enabled = canSend && !voice.listening;
  return (
    <Form
      onSubmit={() => {
        if (enabled) onSend();
      }}
    >
      <label className="sr-only" htmlFor={field.id}>
        {label}
      </label>
      <div
        className="conversation-compose-input"
        data-voice={voice.open || undefined}
        data-show-field={voice.showField || undefined}
        onKeyDown={(event) => {
          if (
            voice.open &&
            event.key === "Escape" &&
            !event.defaultPrevented &&
            !event.nativeEvent.isComposing &&
            event.currentTarget.contains(event.target as Node)
          ) {
            event.stopPropagation();
            voice.escape();
          }
        }}
      >
        {beforeField}
        <div className="thread-message-field">
          {!voice.open && attachment}
          <Textarea
            {...field}
            value={
              voice.listening
                ? [field.value, voice.preview].filter(Boolean).join(" ")
                : field.value
            }
            readOnly={voice.listening || field.readOnly}
            placeholder={
              voice.listening
                ? "Ask a question or give a direction…"
                : voice.open
                  ? "Type your message…"
                  : placeholder
            }
            rows={1}
            onKeyDown={(event) => composerKeyDown(event, enabled)}
          />
        </div>
        {voice.panel}
        <div className="thread-message-controls">
          {voice.open ? (
            voice.controls
          ) : (
            <>
              {controls}
              {voice.toggle}
            </>
          )}
          {alternateAction ??
            ((!voice.open || voice.showSend) && (
              <TooltipButton
                type="submit"
                disabled={!enabled}
                size="icon"
                aria-label={sendLabel}
              >
                {sending ? (
                  <Loader2 size={16} className="loading-spinner" />
                ) : (
                  <ArrowUp size={16} />
                )}
              </TooltipButton>
            ))}
        </div>
      </div>
      {children}
    </Form>
  );
}
