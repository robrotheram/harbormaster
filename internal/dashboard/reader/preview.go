package reader

import (
	"bytes"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	"image/png"
)

// Preview returns only static pixels. Never interpret an uploaded file as HTML
// or SVG, and check the decoded size before allocating a bitmap.
func Preview(raw []byte) Document {
	fallback := Document{Binary: true, Markdown: "No preview available for this file."}
	config, _, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil || config.Width > 4096 || config.Height > 8192 || config.Width*config.Height > 4000000 {
		return fallback
	}
	im, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return fallback
	}
	var buf bytes.Buffer
	if png.Encode(&buf, im) != nil || buf.Len() > 6<<20 {
		return fallback
	}
	return Document{Binary: true, Markdown: "![File preview](harbor-preview)", Images: map[string][]byte{"harbor-preview": buf.Bytes()}}
}
