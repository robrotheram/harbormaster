import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  ColorPicker,
  parseColor,
  type Color,
} from "@ark-ui/react/color-picker";
import { Check } from "lucide-react";
import { useFullscreenPortal } from "@/shared/fullscreen";
import { defaultNoteColor } from "./room-sync";

const presets = [
  ["Yellow", defaultNoteColor],
  ["Coral", "#ee917b"],
  ["Rose", "#dc87ad"],
  ["Violet", "#aa92d7"],
  ["Blue", "#80b9df"],
  ["Mint", "#83c7ab"],
] as const;

function hex(color: Color) {
  const rgba = color.toString("hexa").toLowerCase();
  return rgba.endsWith("ff") ? rgba.slice(0, 7) : rgba;
}

export function BoardColorPicker({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  disabled: boolean;
  onChange: (color: string) => void;
}) {
  const portal = useFullscreenPortal();
  const saved = useMemo(() => parseColor(value), [value]);
  // Retain the hue of a gray or black selection while its RGB value stays the same.
  const [model, setModel] = useState(saved);
  const selected = hex(model) === value ? model : saved;
  const colorName = presets.find(([, color]) => color === value)?.[0] ?? value;
  function publish(color: Color) {
    setModel(color);
    const next = hex(color);
    if (next !== value) onChange(next);
  }

  return (
    <ColorPicker.Root
      data-note-control
      value={selected}
      format="hsla"
      disabled={disabled}
      lazyMount
      unmountOnExit
      positioning={{ placement: "bottom-start", strategy: "fixed", gutter: 8 }}
      onValueChange={({ value: color }) => publish(color)}
    >
      <ColorPicker.Control>
        <ColorPicker.Trigger
          className="note-color-control"
          aria-label={label}
          aria-description={`Current color: ${colorName}`}
          title={`Choose ${label.toLowerCase()}`}
        >
          <ColorPicker.TransparencyGrid />
          <ColorPicker.ValueSwatch asChild>
            <span />
          </ColorPicker.ValueSwatch>
        </ColorPicker.Trigger>
      </ColorPicker.Control>
      {createPortal(
        <ColorPicker.Positioner
          data-note-control
          className="note-picker-positioner"
        >
          <ColorPicker.Content
            aria-label={`${label} palette`}
            className="note-picker-popover"
          >
            <div className="note-picker-channel">
              <span aria-hidden="true">Hue</span>
              <ColorPicker.ChannelSlider
                channel="hue"
                className="note-picker-slider"
              >
                <ColorPicker.ChannelSliderTrack />
                <ColorPicker.ChannelSliderThumb
                  aria-label="Hue"
                  className="note-picker-thumb"
                />
              </ColorPicker.ChannelSlider>
            </div>
            <ColorPicker.SwatchGroup
              role="group"
              aria-label="Preset colors"
              className="note-picker-presets"
            >
              {presets.map(([name, color]) => (
                <ColorPicker.SwatchTrigger
                  key={name}
                  value={color}
                  aria-label={name}
                  title={name}
                  aria-pressed={value === color}
                >
                  {value === color && <Check size={14} aria-hidden="true" />}
                </ColorPicker.SwatchTrigger>
              ))}
            </ColorPicker.SwatchGroup>
          </ColorPicker.Content>
        </ColorPicker.Positioner>,
        portal ?? document.body,
      )}
    </ColorPicker.Root>
  );
}
