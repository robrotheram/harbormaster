import { useEffect, useState } from "react";
import "./viewer.css";
import { Download, ZoomIn } from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { Modal } from "@/shared/components";
import { imageFileType } from "@/shared/file-content";

export function useBlobURL(blob?: Blob, type?: string) {
  const [url, setURL] = useState<{ blob: Blob; src: string }>();
  useEffect(() => {
    if (!blob) return;
    const src = URL.createObjectURL(
      type ? blob.slice(0, blob.size, type) : blob,
    );
    setURL({ blob, src });
    return () => URL.revokeObjectURL(src);
  }, [blob, type]);
  return url?.blob === blob ? url?.src : undefined;
}

function hexPreview(bytes: Uint8Array) {
  const rows = [];
  for (let i = 0; i < bytes.length; i += 16) {
    const row = bytes.slice(i, i + 16);
    rows.push(
      Array.from(row, (b) => b.toString(16).padStart(2, "0")).join(" "),
    );
  }
  return rows.join("\n");
}

export function BinaryPreview({
  file,
  path,
  label,
}: {
  file: { blob: Blob; prefix?: Uint8Array };
  path: string;
  label?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [dimensions, setDimensions] = useState("");
  const type = imageFileType(path);
  const download = useBlobURL(label ? file.blob : undefined);
  const preview = useBlobURL(type ? file.blob : undefined, type);
  const suffix = label ? " (" + label + ")" : "";
  const name = path.split("/").at(-1);
  const { blob } = file;
  const [bytes, setBytes] = useState<Uint8Array>();
  useEffect(() => {
    if (file.prefix || (type && !failed)) return;
    let current = true;
    void blob
      .slice(0, 64)
      .arrayBuffer()
      .then((data) => {
        if (current) setBytes(new Uint8Array(data));
      });
    return () => {
      current = false;
    };
  }, [blob, file.prefix, type, failed]);
  const prefix = file.prefix ?? bytes;
  return (
    <figure>
      <figcaption>
        <strong>{label}</strong>
        {dimensions && <span>{dimensions}</span>}
        <span>
          {blob.size < 1024
            ? blob.size + " B"
            : (blob.size / 1024).toLocaleString(undefined, {
                maximumFractionDigits: 1,
              }) + " KiB"}
        </span>
        {label && download && (
          <TooltipButton
            variant="ghost"
            size="icon-xs"
            asChild
            aria-label={"Download " + path + suffix}
          >
            <a href={download} download={name}>
              <Download aria-hidden="true" />
            </a>
          </TooltipButton>
        )}
      </figcaption>
      {type && !failed
        ? preview && (
            <button
              className="review-image"
              aria-label={"Enlarge " + path + suffix}
              onClick={() => setExpanded(true)}
            >
              <img
                src={preview}
                alt={path + suffix}
                onError={() => setFailed(true)}
                onLoad={({ currentTarget: img }) =>
                  setDimensions(img.naturalWidth + " × " + img.naturalHeight)
                }
              />
              <ZoomIn />
            </button>
          )
        : prefix && (
            <div className="review-bytes">
              <small>
                {failed ? "Image could not be decoded. " : ""}
                {blob.size > prefix.length
                  ? "First 64 bytes"
                  : blob.size
                    ? "File bytes"
                    : "Empty file"}
              </small>
              <pre>{hexPreview(prefix)}</pre>
            </div>
          )}
      {expanded && (
        <Modal
          title={label ? label + " · " + name : path}
          wide
          className="sm:max-w-[92vw]"
          onClose={() => setExpanded(false)}
        >
          <img
            src={preview}
            className="mx-auto max-h-[74dvh] max-w-full object-contain"
            alt={path}
          />
        </Modal>
      )}
    </figure>
  );
}
