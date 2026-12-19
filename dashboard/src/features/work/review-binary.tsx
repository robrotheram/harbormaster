import { useQuery } from "@tanstack/react-query";
import { reviewFileQuery } from "../project-files/api";
import { QueryErrorNotice } from "@/shared/components";
import { BinaryPreview } from "../file-viewer/binary-preview";
export function ReviewBinary({
  url,
  path,
  version,
  side,
}: {
  url: string;
  path: string;
  version: string;
  side: "before" | "after";
}) {
  const file = useQuery(reviewFileQuery(url, path, version, side));
  const name = path.split("/").at(-1);
  if (file.isError)
    return <QueryErrorNotice query={file} retrying={file.isFetching} />;
  if (!file.data)
    return (
      <div role="status" className="review-loading">
        Loading {name}…
      </div>
    );
  return (
    <BinaryPreview
      path={path}
      file={file.data}
      label={side === "before" ? "Before" : "After"}
    />
  );
}
