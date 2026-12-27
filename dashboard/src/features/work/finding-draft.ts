import type { Finding } from "./review-security.model";

// Drafts may become instructions. Only interpolate structured identifiers,
// quoted file paths and version numbers, never scanner prose or matched bytes.
function identifier(value?: string) {
  return value && /^[a-zA-Z0-9_@][a-zA-Z0-9@_./:+-]{0,159}$/.test(value)
    ? value
    : "";
}

export function findingDraft(rows: Finding[]) {
  return rows
    .map((row) => {
      const rule = identifier(row.rule) || "Trivy finding";
      const repo = identifier(row.repo);
      const path =
        row.path &&
        /^[\p{L}\p{N}._+@ /-]{1,512}$/u.test(row.path) &&
        !row.path.split("/").includes("..")
          ? row.path
          : "";
      const location = path || repo || "project root";
      const line =
        path && row.line && Number.isSafeInteger(row.line) && row.line > 0
          ? ` L${row.line}`
          : "";
      const ref = `${rule} in \`${location}\`${line}`;
      if (row.type === "Secret")
        return `- Check the suspected secret flagged by ${ref}.`;
      const pkg = row.type === "Dependency" && identifier(row.name);
      const fix =
        row.fix &&
        /^v?\d[0-9a-zA-Z.+_-]*(?:, ?v?\d[0-9a-zA-Z.+_-]*)*$/.test(row.fix) &&
        row.fix.length <= 120
          ? row.fix
          : "";
      if (pkg && fix)
        return `- Upgrade ${pkg} to a fixed version (${fix}) for ${ref}.`;
      return `- Review ${ref}${pkg ? ` (${pkg})` : ""}.`;
    })
    .join("\n");
}
