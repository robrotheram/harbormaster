import { useEffect, useMemo, useSyncExternalStore } from "react";
import { parseColor } from "@ark-ui/react/color-picker";
import { useUserSession } from "@/features/auth/session";

const changeEvent = "workbench:board-color";
const sessionColors = new Map<string, string>();
const localHue = Math.floor(Math.random() * 360);

function userHue(id: string) {
  let hash = 2166136261;
  for (const ch of id) hash = Math.imul(hash ^ ch.codePointAt(0)!, 16777619);
  return (hash >>> 0) % 360;
}

function savedColor(key: string) {
  let color = sessionColors.get(key);
  try {
    color = localStorage.getItem(key) ?? color;
  } catch {
    // The in-memory preference still works when browser storage is unavailable.
  }
  return color && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(color)
    ? color
    : undefined;
}

function saveColor(key: string, color: string) {
  sessionColors.set(key, color);
  try {
    localStorage.setItem(key, color);
  } catch {}
  window.dispatchEvent(new Event(changeEvent));
}

function subscribe(refresh: () => void) {
  window.addEventListener("storage", refresh);
  window.addEventListener(changeEvent, refresh);
  return () => {
    window.removeEventListener("storage", refresh);
    window.removeEventListener(changeEvent, refresh);
  };
}

export function useBoardColor() {
  const session = useUserSession();
  const id = session.status === "authenticated" ? session.user.id : null;
  const key = "workbench.board-color." + (id ? "user." + id : "local");
  const initial = useMemo(() => {
    const hue = id ? userHue(id) : localHue;
    return parseColor(`hsl(${hue}, 64%, 68%)`).toString("hex").toLowerCase();
  }, [id]);
  const color = useSyncExternalStore(
    subscribe,
    () => savedColor(key) ?? initial,
  );
  useEffect(() => {
    // Local access has no account ID. Remember this browser's starting color.
    if (!id && !savedColor(key)) saveColor(key, initial);
  }, [id, key, initial]);
  return [color, (next: string) => saveColor(key, next)] as const;
}
