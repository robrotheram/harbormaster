import { useRef, useState } from "react";
import { PageIcon } from "./page-icon";
import { FileSymlink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipButton } from "@/shared/tooltip-button";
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
      <TooltipButton
        variant="ghost"
        size="icon-sm"
        aria-label="Link page"
        disabled={disabled || !pages.length}
        onClick={() => {
          inserted.current = false;
          setSearch("");
        }}
      >
        <FileSymlink aria-hidden="true" />
      </TooltipButton>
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
            placeholder="Find pages, diagrams or folders…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <ul className="max-h-[45dvh] overflow-auto text-sm">
            {matches.map((page) => (
              <li key={page.path}>
                <Button
                  type="button"
                  variant="ghost"
                  className="h-auto w-full justify-start gap-2 px-2 py-2 text-left whitespace-normal break-all"
                  onClick={() => {
                    setSearch(null);
                    inserted.current = true;
                    insert(pageLink(folder, page));
                  }}
                >
                  <PageIcon icon={icons?.[page.path]} diagram={page.diagram} />
                  {label(page)}
                </Button>
              </li>
            ))}
            {!matches.length && <li role="status">No matching pages.</li>}
          </ul>
        </Modal>
      )}
    </>
  );
}
