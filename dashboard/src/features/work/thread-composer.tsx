import type { ComponentProps, ReactNode } from "react";
import { ArrowUp, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Form } from "@/shared/components";
import { composerKeyDown } from "./composer-keydown";

export function ThreadComposer({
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
  return (
    <Form
      onSubmit={() => {
        if (canSend) onSend();
      }}
    >
      <label className="sr-only" htmlFor={field.id}>
        {label}
      </label>
      <div className="conversation-compose-input">
        {beforeField}
        <div className="thread-message-field">
          {attachment}
          <Textarea
            {...field}
            rows={1}
            onKeyDown={(event) => composerKeyDown(event, canSend)}
          />
        </div>
        <div className="thread-composer-footer">
          <div className="thread-message-controls">
            {controls}
            <div className="conversation-compose-actions">
              {alternateAction ?? (
                <Button
                  type="submit"
                  disabled={!canSend}
                  size="icon"
                  aria-label={sendLabel}
                  title={sendLabel}
                >
                  {sending ? (
                    <Loader2 size={16} className="loading-spinner" />
                  ) : (
                    <ArrowUp size={16} />
                  )}
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
      {children}
    </Form>
  );
}
