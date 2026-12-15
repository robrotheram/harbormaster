import { useState, useSyncExternalStore } from "react";
import { useUserSession } from "@/features/auth/session";

export const localVoices = [
  { id: "alba", name: "Alba" },
  { id: "cori", name: "Cori" },
  ...(import.meta.env.VITE_ENABLE_ALAN === "1"
    ? [{ id: "alan", name: "Alan" } as const]
    : []),
] as const;
export type LocalVoice = (typeof localVoices)[number]["id"];
export type ReplyVoice = LocalVoice | "system";

export function isReplyVoice(value: unknown): value is ReplyVoice {
  return value === "system" || localVoices.some(({ id }) => id === value);
}

export const speeds = [1, 1.15, 1.3, 1.5];

type Preferences = {
  voice: ReplyVoice;
  rate: number;
  read: boolean;
  autoSend: boolean;
};

function load(key: string): Preferences {
  const defaults: Preferences = {
    voice: "alba",
    rate: 1.15,
    read: true,
    autoSend: true,
  };
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    return {
      voice: isReplyVoice(saved?.voice) ? saved.voice : defaults.voice,
      rate: speeds.includes(saved?.rate) ? saved.rate : defaults.rate,
      autoSend: saved?.autoSend !== false,
      read: typeof saved?.read === "boolean" ? saved.read : defaults.read,
    };
  } catch {
    return defaults;
  }
}

function subscribeVoices(refresh: () => void) {
  const service = window.speechSynthesis;
  service?.addEventListener?.("voiceschanged", refresh);
  return () => service?.removeEventListener?.("voiceschanged", refresh);
}

export function useVoicePreferences() {
  const session = useUserSession();
  const key =
    "workbench.discussion-voice." +
    (session.status === "authenticated" ? "user." + session.user.id : "local");
  const [state, setState] = useState(() => ({ key, prefs: load(key) }));
  if (state.key !== key) setState({ key, prefs: load(key) });
  const systemAvailable = useSyncExternalStore(
    subscribeVoices,
    () =>
      !!window.speechSynthesis?.getVoices().length &&
      !!window.SpeechSynthesisUtterance,
  );
  const voice: ReplyVoice = !window.AudioContext
    ? "system"
    : state.prefs.voice === "system" && !systemAvailable
      ? "alba"
      : state.prefs.voice;
  function update(changes: Partial<Preferences>) {
    const prefs = { ...state.prefs, ...changes };
    setState({ key, prefs });
    try {
      localStorage.setItem(key, JSON.stringify(prefs));
    } catch {
      // Keep the selection for this conversation if storage is unavailable.
    }
  }
  return { ...state.prefs, voice, systemAvailable, update, key };
}
