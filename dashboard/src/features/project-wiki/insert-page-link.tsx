import { useRef, useState } from "react";
import { FileText, Link2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/shared/components";
import type { SavedEntry } from "@/features/project-files/api";
import { pageLink, pageName } from "./wiki-tree";

export function InsertPageLink({
  folder,
  pages,
  insert,
  disabled,
}: {
  folder: string;
  pages: SavedEntry[];
  insert: (text: string) => void;
  disabled: boolean;
}) {
  const inserted = useRef(false);
  const [search, setSearch] = useState<string | null>(null);
  const matches =
    search === null
      ? []
      : pages.filter((page) =>
          page.path
            .slice(5)
            .toLocaleLowerCase()
            .includes(search.trim().toLocaleLowerCase()),
        );
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled || !pages.length}
        onClick={() => {
          inserted.current = false;
          setSearch("");
        }}
      >
        <Link2 /> Link page
      </Button>
      {search !== null && (
        <Modal
          title="Link to a page"
          onClose={() => setSearch(null)}
          onCloseAutoFocus={(event) => {
            if (inserted.current) event.preventDefault();
          }}
        >
          <Input
            autoFocus
            type="search"
            aria-label="Search documentation"
            placeholder="Find pages or folders…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <ul className="max-h-[45dvh] overflow-auto text-sm">
            {matches.map((page) => (
              <li key={page.path}>
                <button
                  type="button"
                  className="flex w-full items-center gap-2 px-2 py-2 text-left break-all hover:bg-muted focus-visible:bg-muted"
                  onClick={() => {
                    setSearch(null);
                    inserted.current = true;
                    insert(pageLink(folder, page));
                  }}
                >
                  <FileText className="size-4 shrink-0" />
                  {pageName(page.path.slice(5))}
                </button>
              </li>
            ))}
            {!matches.length && <li role="status">No matching pages.</li>}
          </ul>
        </Modal>
      )}
    </>
  );
}
