import { useLayoutEffect, useRef } from "react";
import { basicSetup, EditorView } from "codemirror";
import { Compartment, EditorState } from "@codemirror/state";
import { indentWithTab } from "@codemirror/commands";
import { keymap } from "@codemirror/view";
import { syntaxHighlighting } from "@codemirror/language";
import { oneDarkHighlightStyle } from "@codemirror/theme-one-dark";
import { javascript } from "@codemirror/lang-javascript";
import { css } from "@codemirror/lang-css";
import { go } from "@codemirror/lang-go";
import { html } from "@codemirror/lang-html";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { yaml } from "@codemirror/lang-yaml";

function language(path: string) {
  const ext = path.split(".").at(-1)?.toLowerCase() ?? "";
  switch (ext) {
    case "js":
    case "jsx":
    case "mjs":
    case "cjs":
      return javascript({ jsx: true });
    case "ts":
    case "tsx":
    case "mts":
    case "cts":
      return javascript({ typescript: true, jsx: ext === "tsx" });
    case "css":
      return css();
    case "go":
      return go();
    case "html":
    case "htm":
      return html();
    case "json":
      return json();
    case "markdown":
    case "md":
      return markdown();
    case "py":
      return python();
    case "yaml":
    case "yml":
      return yaml();
    default:
      return [];
  }
}

const access = new Compartment();
const theme = new Compartment();
function mode(readOnly: boolean) {
  return [
    EditorState.readOnly.of(readOnly),
    EditorView.editable.of(!readOnly),
    EditorView.contentAttributes.of({
      "aria-label": "File contents",
      "aria-readonly": String(readOnly),
      "aria-multiline": "true",
      tabindex: "0",
      spellcheck: "false",
      autocapitalize: "off",
      autocorrect: "off",
    }),
  ];
}

function colors() {
  const dark = document.documentElement.classList.contains("dark");
  return [
    EditorView.theme({}, { dark }),
    dark ? syntaxHighlighting(oneDarkHighlightStyle) : [],
  ];
}

type Props = {
  path: string;
  value: string;
  readOnly: boolean;
  autoFocus: boolean;
  onChange: (text: string) => void;
  onSave: () => void;
};

export function SourceEditor(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  const editor = useRef<EditorView | null>(null);
  const text = useRef<string>(undefined);
  useLayoutEffect(() => {
    latest.current = props;
  });

  useLayoutEffect(() => {
    const view = new EditorView({ parent: host.current! });
    editor.current = view;
    const observer = new MutationObserver(() =>
      view.dispatch({ effects: theme.reconfigure(colors()) }),
    );
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => {
      observer.disconnect();
      view.destroy();
      editor.current = null;
      text.current = undefined;
    };
  }, [props.path]);

  useLayoutEffect(() => {
    const view = editor.current!;
    if (text.current === props.value) {
      if (view.state.readOnly !== props.readOnly)
        view.dispatch({ effects: access.reconfigure(mode(props.readOnly)) });
      return;
    }
    // Reset undo history when the document is replaced from disk.
    const focus = text.current === undefined && props.autoFocus;
    text.current = props.value;
    const state = EditorState.create({
      doc: props.value,
      extensions: [
        basicSetup,
        language(props.path),
        theme.of(colors()),
        access.of(mode(props.readOnly)),
        keymap.of([
          indentWithTab,
          {
            key: "Mod-s",
            run: () => {
              latest.current.onSave();
              return true;
            },
          },
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            text.current = update.state.doc.toString();
            latest.current.onChange(text.current);
          }
        }),
      ],
    });
    view.setState(state);
    if (focus) view.focus();
  }, [props.path, props.value, props.autoFocus, props.readOnly]);
  return <div className="task-editor-code" ref={host} />;
}
