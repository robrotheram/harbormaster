export function projectInitials(name: string) {
  return name
    .trim()
    .split(/\s+/, 2)
    .map((word) => Array.from(word)[0])
    .join("")
    .toUpperCase();
}
