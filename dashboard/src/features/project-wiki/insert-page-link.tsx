import { useRef, useState } from "react";
import { PageIcon } from "./page-icon";
import { FileSymlink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/shared/components";
import { pageLink, type PageItem } from "./wiki-tree";

export function InsertPageLink({
  folder,
  pages,
  icons,
  locations,
  insert,
  disabled,
}: {
  folder: string;
  pages: PageItem[];
  icons?: Record<string, string>;
  locations: Map<string, string>;
  insert: (text: string) => void;
  disabled: boolean;
}) {
  const inserted = useRef(false);
  const [search, setSearch] = useState<string | null>(null);
  const label = (page: PageItem) =>
    (locations.get(page.path) + "/" + page.title).slice(5);
  const query = search?.trim().toLocaleLowerCase();
  const matches =
    search === null
      ? []
      : pages.filter((page) =>
          label(page)
            .toLocaleLowerCase()
            .includes(query ?? ""),
        );
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="Link page"
        title="Link page"
        disabled={disabled || !pages.length}
        onClick={() => {
          inserted.current = false;
          setSearch("");
        }}
      >
        <FileSymlink />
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
                  <PageIcon icon={icons?.[page.path]} />
                  {label(page)}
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
