import { useQuery } from "@tanstack/react-query";
import { encodeFile } from "@/features/project-files/api";
import { privateContentOptions } from "@/shared/private-content";

export function imagePath(project: string, version: string) {
  return `/ui-api/projects/${encodeURIComponent(project)}/file-versions/${version}/content`;
}

export async function imageData(file: File) {
  const content = await encodeFile(file);
  const header = atob(content.slice(0, 16));
  const type = header.startsWith("\x89PNG\r\n\x1a\n")
    ? "png"
    : header.startsWith("\xff\xd8\xff")
      ? "jpeg"
      : /^GIF8[79]a/.test(header)
        ? "gif"
        : header.startsWith("RIFF") && header.slice(8) === "WEBP"
          ? "webp"
          : null;
  if (!type) throw new Error("Choose a PNG, JPEG, GIF or WebP image.");
  const src = `data:image/${type};base64,${content}`;
  const image = new Image();
  image.src = src;
  await image.decode();
  return { src, type, content };
}

export function useReportImage(
  project: string,
  version?: string,
  upload?: { id: string; file: File },
) {
  return useQuery({
    ...privateContentOptions,
    queryKey: ["report-image", project, version, upload?.id],
    enabled: !!version || !!upload,
    retry: false,
    staleTime: Infinity,
    queryFn: async ({ signal }) => {
      if (upload) return imageData(upload.file);
      const response = await fetch(imagePath(project, version!), {
        signal,
        cache: "no-store",
      });
      if (!response.ok) throw new Error("Could not load this image.");
      return imageData(new File([await response.blob()], "image"));
    },
  });
}

export function ReportImage({
  project,
  src,
  alt,
  width,
  height,
}: {
  project: string;
  src?: string;
  alt?: string;
  width?: string | number;
  height?: string | number;
}) {
  const match = src?.match(/\/(pf_[a-zA-Z0-9_-]+)\/content$/);
  const version =
    match && src === imagePath(project, match[1]) ? match[1] : undefined;
  const image = useReportImage(project, version);
  if (!version) return alt ? <span>{alt}</span> : null;
  if (!image.data)
    return (
      <span>
        {image.isError
          ? `Image unavailable${alt ? ": " + alt : ""}`
          : "Loading image…"}
      </span>
    );
  return (
    <img
      src={image.data.src}
      alt={alt ?? ""}
      width={width}
      height={height}
      style={
        width
          ? { width: Number(width), height: height ? Number(height) : "auto" }
          : undefined
      }
      className="report-image"
      data-rasterize=""
    />
  );
}
