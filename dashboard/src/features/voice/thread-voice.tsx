import { Checkbox } from "@/components/ui/checkbox";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { LocalDictation } from "./local-dictation";
import {
  isReplyVoice,
  localVoices,
  speeds,
  useVoicePreferences,
} from "./voice-preferences";
import { ReplyAudio } from "./reply-audio";
import { NativeSelect } from "@/components/ui/native-select";
import { useFullscreenPortal } from "@/shared/fullscreen";
import { Popover } from "radix-ui";
import { VoiceWave } from "./voice-wave";
import {
  ArrowUp,
  Check,
  Mic,
  MicOff,
  Settings2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipButton } from "@/shared/tooltip-button";
import "./thread-voice.css";

interface Recognition {
  lang: string;
  interimResults: boolean;
  onstart: () => void;
  onresult: (event: SpeechRecognitionEvent) => void;
  onerror: (event: SpeechRecognitionErrorEvent) => void;
  onend: () => void;
  start(): void;
  stop(): void;
  abort(): void;
}

type RecognitionConstructor = new () => Recognition;

function recognitionClass() {
  const browser = window as Window & {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  };
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}

const errors: Partial<Record<SpeechRecognitionErrorCode, string>> = {
  "not-allowed": "Allow microphone access in your browser and try again.",
  "service-not-allowed": "Speech recognition is blocked in this browser.",
  "audio-capture": "Check your microphone connection and try again.",
  "no-speech": "No speech detected. Try again or type your message.",
  network:
    "Speech recognition could not connect. Try again or type your message.",
};

function spokenText(text: string) {
  return text
    .replace(/```[\s\S]*?```/g, "Code shown in the conversation.")
    .replace(/!?\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/^\s*(?:#+|>|[-*])\s+/gm, "")
    .replace(/\*\*|`/g, "")
    .trim();
}

export function useThreadVoice({
  active,
  scope,
  fieldId,
  question,
  setQuestion,
  busy,
  thinking,
  getReply,
  maxBytes,
  maxLength,
  outputOnly = false,
}: {
  active: boolean;
  scope: string;
  fieldId: string;
  question: string;
  setQuestion: (text: string) => void;
  busy: boolean;
  thinking: boolean;
  getReply: (id: string) => string | undefined;
  maxBytes: number;
  maxLength?: number;
  outputOnly?: boolean;
}) {
  const portal = useFullscreenPortal();
  const Recognition = recognitionClass();
  const { voice, rate, read, autoSend, systemAvailable, update, key } =
    useVoicePreferences();
  const canSpeak = !!window.AudioContext || systemAvailable;
  const localInput =
    !Recognition &&
    !!navigator.mediaDevices?.getUserMedia &&
    !!window.AudioWorkletNode;
  const canListen = !!(Recognition || localInput) && window.isSecureContext;
  const [starting, setStarting] = useState(false);
  const local = useRef<LocalDictation | null>(null);
  const [audio] = useState(() => new ReplyAudio());
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const [muteReply, setMuteReply] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [speaking, setSpeaking] = useState<string>();
  const [expected, setExpected] = useState<{
    id: string;
    text?: string;
    session: number;
  }>();
  const mic = useRef<Recognition | null>(null);

  const session = useRef(0);
  const listening = preview !== null;

  const completed = useRef<{ draft: string; send: boolean } | null>(null);
  useLayoutEffect(() => {
    if (preview === null) return;
    const field = document.getElementById(fieldId);
    if (field) field.scrollTop = field.scrollHeight;
  }, [preview]);

  function cancelInput() {
    completed.current = null;
    const input = mic.current;
    mic.current = null;
    input?.abort();
    local.current?.abort();
    setStarting(false);
    setPreview(null);
  }

  const silence = useCallback(() => {
    audio.stop();
    setPlaying(false);
    setSpeaking(undefined);
  }, [audio]);

  function close() {
    session.current++;
    cancelInput();
    local.current?.close();
    local.current = null;
    silence();
    audio.close();
    setExpected(undefined);
    setError("");
    setMuteReply(false);
    setOpen(false);
  }

  useLayoutEffect(() => {
    function hide() {
      if (document.hidden) close();
    }
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      close();
    };
  }, [active, scope, key]);

  // Submit once the controlled field has the final text. Let the chat's
  // normal form handler enforce its permissions, limits and busy state.
  useEffect(() => {
    if (listening || !completed.current) return;
    const { draft, send } = completed.current;
    completed.current = null;
    if (!active || !open || document.hidden || draft !== question) return;
    const field = document.getElementById(fieldId);
    if (
      !(field instanceof HTMLTextAreaElement) ||
      field.disabled ||
      field.value !== draft
    )
      return;
    if (send) {
      field.form?.requestSubmit();
    } else if (!window.matchMedia("(pointer: coarse)").matches) {
      field.focus();
      field.setSelectionRange(draft.length, draft.length);
    }
  }, [active, open, listening, question, fieldId]);

  function inputError(message: string) {
    local.current?.close();
    local.current = null;
    setStarting(false);
    setPreview(null);
    setError(message);
  }

  function complete(text: string, send = autoSend) {
    text = text.trim();
    setPreview(null);
    setStarting(false);
    if (!text) return setError(errors["no-speech"]!);
    const draft = [question.trimEnd(), text].filter(Boolean).join(" ");
    if (
      (maxLength && draft.length > maxLength) ||
      new TextEncoder().encode(draft).length > maxBytes
    )
      return setError(
        "That would exceed the message limit. Try a shorter request.",
      );
    completed.current = { draft, send };
    setQuestion(draft);
  }

  function finish() {
    if (local.current) return local.current.stop();
    if (!preview) return mic.current?.stop();
    cancelInput();
    complete(preview);
  }

  function listen() {
    if (listening || busy || thinking || outputOnly) return;
    setOpen(true);
    setError("");
    if (!canListen) return;
    session.current++;
    silence();
    setExpected(undefined);
    setPreview("");
    setStarting(true);
    try {
      if (!Recognition) {
        local.current ??= new LocalDictation(inputError);
        void local.current.start(setPreview, complete, () =>
          setStarting(false),
        );
      } else {
        const input = new Recognition();
        mic.current = input;
        input.lang = navigator.language;
        input.interimResults = true;
        input.onstart = () => {
          if (mic.current === input) setStarting(false);
        };
        let transcript = "";
        input.onresult = ({ results }) => {
          if (mic.current !== input) return;
          setStarting(false);
          const parts = Array.from(results);
          transcript = parts
            .map((item) => item[0].transcript.trim())
            .join(" ")
            .trim();
          if (parts.length && parts.every((item) => item.isFinal)) {
            mic.current = null;
            input.abort();
            complete(transcript);
          } else setPreview(transcript);
        };
        input.onerror = ({ error }) => {
          if (mic.current !== input) return;
          mic.current = null;
          inputError(
            errors[error] ??
              "Could not recognise speech. Try again or type your message.",
          );
        };
        input.onend = () => {
          if (mic.current !== input) return;
          mic.current = null;
          // An unexpected disconnect can leave an unconfirmed partial result.
          complete(transcript, false);
        };
        input.start();
      }
    } catch {
      cancelInput();
      return inputError(
        "Could not start the microphone. Check browser permissions.",
      );
    }
    if (read) audio.prepare(voice);
  }

  const speak = useCallback(
    (id = "test", text = "Voice playback is working.") => {
      setError("");
      setPlaying(false);
      setSpeaking(id);
      audio.play(
        spokenText(text),
        rate,
        voice,
        () => setPlaying(true),
        (message) => {
          setPlaying(false);
          setSpeaking(undefined);
          if (message) setError(message);
        },
      );
    },
    [audio, voice, rate],
  );

  // A shared conversation can receive other replies before our refresh.
  // Read only the revision or run acknowledged by this tab, once.
  function onSend() {
    silence();
    setMuteReply(false);
    setExpected(undefined);
    if (active && open && read && canSpeak) audio.prepare(voice);
    const current = ++session.current;
    return (id: string, text?: string) => {
      if (active && open && read && canSpeak && current === session.current)
        setExpected({ id, text, session: current });
    };
  }
  const answer = expected && (expected.text ?? getReply(expected.id));
  useLayoutEffect(() => {
    if (
      !expected ||
      expected.session !== session.current ||
      !answer ||
      !active ||
      !open ||
      !read ||
      listening
    )
      return;
    setExpected(undefined);
    if (!muteReply) speak(expected.id, answer);
  }, [expected, answer, active, open, read, listening, speak, muteReply]);

  const reading = speaking !== undefined;
  // Playback can start from a reply, a dialog or the voice settings.
  // Consume Escape before the focused control closes its surrounding UI.
  useLayoutEffect(() => {
    if (!active || !reading) return;
    function stopPlayback(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented)
        return;
      event.preventDefault();
      event.stopPropagation();
      silence();
    }
    window.addEventListener("keydown", stopPlayback, true);
    return () => window.removeEventListener("keydown", stopPlayback, true);
  }, [active, reading, silence]);

  const reviewing = !listening && !!question.trim();
  function status() {
    if (starting) return "Starting microphone…";
    if (listening) return "Listening…";
    if (reading) return playing ? "Speaking" : "Preparing audio…";
    if (thinking) return "Thinking…";
    if (outputOnly) return "Task finished";
    if (reviewing) return "Review your message";
    if (!canListen) return "Voice controls";
    return "Ready to talk";
  }

  function escape() {
    if (listening) cancelInput();
    else if (reading) silence();
    else close();
  }
  const settings = (canSpeak || canListen) && (
    <Popover.Root>
      <Popover.Trigger asChild>
        <TooltipButton
          variant="ghost"
          size="icon-lg"
          aria-label="Voice settings"
          disabled={listening}
        >
          <Settings2 />
        </TooltipButton>
      </Popover.Trigger>
      <Popover.Portal container={portal}>
        <Popover.Content
          className="thread-model-popover voice-settings"
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          aria-label="Voice settings"
        >
          <strong>Voice settings</strong>
          {canListen && !outputOnly && (
            <label>
              <Checkbox
                checked={autoSend}
                onCheckedChange={(checked) =>
                  update({ autoSend: checked === true })
                }
              />
              Send after speaking
            </label>
          )}
          {localInput && !outputOnly && (
            <p>English dictation runs on this device.</p>
          )}
          {canSpeak && (
            <>
              <label>
                Reply voice
                <NativeSelect
                  aria-label="Reply voice"
                  value={voice}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (!isReplyVoice(value)) return;
                    silence();
                    update({ voice: value });
                    setError("");
                    audio.prepare(value);
                  }}
                >
                  {window.AudioContext &&
                    localVoices.map(({ id, name }) => (
                      <option key={id} value={id}>
                        {name} · English
                      </option>
                    ))}
                  {systemAvailable && (
                    <option value="system">System voice</option>
                  )}
                </NativeSelect>
              </label>
              {voice === "alan" && (
                <p>Alan’s dataset is not licensed for commercial use.</p>
              )}
              <label>
                Speaking speed
                <NativeSelect
                  aria-label="Speaking speed"
                  value={rate}
                  onChange={(event) => {
                    silence();
                    update({ rate: Number(event.target.value) });
                  }}
                >
                  {speeds.map((speed) => (
                    <option key={speed} value={speed}>
                      {speed}×
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label>
                <Checkbox
                  checked={read}
                  onCheckedChange={(checked) => {
                    session.current++;
                    update({ read: checked === true });
                    if (checked === true) audio.prepare(voice);
                    else silence();
                    setExpected(undefined);
                  }}
                />
                Read replies aloud
              </label>
              {reading ? (
                <Button
                  type="button"
                  variant="outline"
                  aria-keyshortcuts="Escape"
                  onClick={silence}
                >
                  <VolumeX /> Stop audio
                </Button>
              ) : (
                <Button type="button" variant="outline" onClick={() => speak()}>
                  <Volume2 /> Test voice
                </Button>
              )}
            </>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
  const closeButton = (
    <TooltipButton
      size="icon-lg"
      variant="ghost"
      aria-label="Close voice controls"
      tooltip={
        thinking
          ? "Exit voice mode and keep the task running"
          : outputOnly
            ? "Close voice controls"
            : "Back to typing"
      }
      onClick={close}
    >
      <X />
    </TooltipButton>
  );

  // Keep memoized run histories stable while partial transcripts change.
  const playback = useCallback(
    (id: string, text: string) => {
      if (!active || !canSpeak || !text.trim()) return null;
      const playing = speaking === id;
      const label = playing ? "Stop reply audio" : "Read reply aloud";
      return (
        <TooltipButton
          size="icon-xs"
          variant="ghost"
          aria-label={label}
          tooltip={playing ? "Stop reply audio (Esc)" : label}
          aria-keyshortcuts={playing ? "Escape" : undefined}
          disabled={listening}
          onClick={() => (playing ? silence() : speak(id, text))}
        >
          {playing ? <VolumeX /> : <Volume2 />}
        </TooltipButton>
      );
    },
    [active, canSpeak, speaking, listening, speak, silence],
  );

  const talkLabel = canListen
    ? autoSend
      ? "Talk and send"
      : "Start talking"
    : "Voice controls";
  const finishLabel = autoSend ? "Send now" : "Finish";
  return {
    fieldId,
    open: active && open,
    escape,
    showField: !canListen || !!preview || !!question || !!error,
    listening,
    preview,
    onSend,
    toggle: active && (
      <TooltipButton
        size="icon"
        variant="outline"
        className="thread-voice-toggle"
        aria-label={talkLabel}
        disabled={busy || thinking || outputOnly}
        onClick={listen}
      >
        <Mic />
      </TooltipButton>
    ),
    panel:
      active &&
      (open ? (
        <div className="thread-voice">
          <div className="voice-header">
            {closeButton}
            <span role="status" className="sr-only">
              {status()}
            </span>
            <div>{settings}</div>
          </div>
          {error && <p role="alert">{error}</p>}
          {!outputOnly && !canListen && (
            <p>
              Voice input needs a supported browser on HTTPS or localhost. You
              can still type.
            </p>
          )}
          {!canSpeak && <p>Spoken replies are unavailable in this browser.</p>}
          {thinking && !listening && !reading ? (
            <div className="voice-thinking" aria-hidden="true" />
          ) : (
            (canListen || reading) && (
              <VoiceWave
                source={
                  listening && !starting
                    ? (local.current ?? "browser-mic")
                    : playing && voice !== "system"
                      ? audio
                      : null
                }
              />
            )
          )}
        </div>
      ) : (
        error && (
          <div className="voice-replay">
            <p role="alert">{error}</p>
            {closeButton}
          </div>
        )
      )),
    controls: listening ? (
      <>
        <TooltipButton
          variant="outline"
          size="icon"
          aria-label="Cancel"
          tooltip="Cancel recording"
          onClick={cancelInput}
        >
          <MicOff />
        </TooltipButton>
        <TooltipButton
          size="icon"
          aria-label={finishLabel}
          disabled={starting}
          onClick={finish}
        >
          {autoSend ? <ArrowUp /> : <Check />}
        </TooltipButton>
      </>
    ) : (
      <>
        {thinking && read && canSpeak && !reading && (
          <TooltipButton
            size="icon"
            variant={muteReply ? "secondary" : "outline"}
            aria-label={muteReply ? "Unmute reply" : "Mute reply"}
            onClick={() => setMuteReply(!muteReply)}
          >
            {muteReply ? <VolumeX /> : <Volume2 />}
          </TooltipButton>
        )}
        {canListen && !outputOnly && !thinking && (
          <TooltipButton
            aria-label={talkLabel}
            tooltip={
              reading
                ? "Interrupt and talk"
                : reviewing && !autoSend
                  ? "Add to message"
                  : talkLabel
            }
            variant={reviewing ? "secondary" : "default"}
            size="icon"
            disabled={busy}
            onClick={listen}
          >
            <Mic />
          </TooltipButton>
        )}
      </>
    ),
    showSend: !listening && !thinking && (!canListen || reviewing),
    playback,
  };
}

export type ThreadVoice = ReturnType<typeof useThreadVoice>;
