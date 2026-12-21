import { Button } from "@/components/ui/button";
import { defaultNoteColor, type BoardNote } from "./room-sync";

export function NoteSidebar({
  id,
  notes,
  draft,
  disabled,
  onSelect,
}: {
  id: string;
  notes: BoardNote[];
  draft: BoardNote | null;
  disabled: boolean;
  onSelect: (id: string) => void;
}) {
  return (
    <aside id={id} className="board-note-sidebar" aria-label="Board notes">
      <h3>
        Notes <span>{notes.length}</span>
      </h3>
      {notes.length ? (
        <ul>
          {notes.map((note) => {
            const active = note.id === draft?.id;
            const text =
              (active ? draft.text.trim() : note.text) || "Blank note";
            const color =
              (active ? draft.color : note.color) ?? defaultNoteColor;
            return (
              <li key={note.id}>
                <Button
                  variant="ghost"
                  className="h-auto items-start font-normal whitespace-normal"
                  type="button"
                  data-note-control
                  disabled={disabled}
                  aria-current={active ? "true" : undefined}
                  onClick={() => onSelect(note.id)}
                >
                  <span
                    className="note-list-dot"
                    style={{ backgroundColor: color }}
                    aria-hidden="true"
                  />
                  <span className="note-list-copy">
                    <span>{text}</span>
                    <small>{note.author}</small>
                  </span>
                </Button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p>No notes yet.</p>
      )}
    </aside>
  );
}
