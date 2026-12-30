import { COORDINATE_SYSTEM } from "@deck.gl/core";
import { BitmapLayer } from "@deck.gl/layers";
import type { DataPage, GeoRasterSpec, RasterData, RasterWindow } from "./api";
import type { XY } from "./geo-geometry";

export type LoadWindow = (
  window: RasterWindow,
  signal: AbortSignal,
) => Promise<DataPage>;
const radius = 6378137;
const radians = Math.PI / 180;

export function rasterBounds(
  spec: GeoRasterSpec,
  window?: RasterWindow,
): GeoRasterSpec["bounds"] {
  const [west, south, east, north] = spec.bounds;
  const dx = (east - west) / spec.width,
    dy = (north - south) / spec.height;
  const [l, b, r, t] = window
    ? [
        west + dx * window.x,
        north - dy * (window.y + window.height),
        west + dx * (window.x + window.width),
        north - dy * window.y,
      ]
    : spec.bounds;
  if (spec.coordinate_system.type === "geographic") return [l, b, r, t];
  const lat = (y: number) => Math.atan(Math.sinh(y / radius)) / radians;
  return [l / radius / radians, lat(b), r / radius / radians, lat(t)];
}

export function gridPosition(
  spec: GeoRasterSpec,
  lng: number,
  lat: number,
): XY {
  const [west, south, east, north] = spec.bounds;
  const projected = spec.coordinate_system.type === "projected";
  const x = projected ? lng * radians * radius : lng;
  const y = projected ? Math.asinh(Math.tan(lat * radians)) * radius : lat;
  return [
    ((x - west) * spec.width) / (east - west),
    ((north - y) * spec.height) / (north - south),
  ];
}

export function rasterValues(data?: RasterData) {
  if (
    !data ||
    ![data.width, data.height].every(
      (n) => Number.isInteger(n) && n > 0 && n <= 384,
    )
  )
    throw new Error("Invalid raster dimensions");
  const bytes = Uint8Array.from(atob(data.float32_le), (c) => c.charCodeAt(0));
  if (bytes.length !== 4 * data.width * data.height)
    throw new Error("Incomplete raster");
  const view = new DataView(bytes.buffer);
  return Float32Array.from({ length: bytes.length / 4 }, (_, i) =>
    view.getFloat32(i * 4, true),
  );
}

export function rasterColors(spec: GeoRasterSpec, values: Float32Array) {
  const colors = spec.colors.map((color) =>
    [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)),
  );
  const [lo, hi] = spec.domain;
  const rgba = new Uint8ClampedArray(values.length * 4);
  values.forEach((v, i) => {
    if (!Number.isFinite(v)) return;
    const t =
      Math.max(0, Math.min(1, (v - lo) / (hi - lo))) * (colors.length - 1);
    const index = Math.min(colors.length - 2, Math.floor(t));
    for (let c = 0; c < 3; c++) {
      const start = colors[index][c];
      rgba[i * 4 + c] = start + (colors[index + 1][c] - start) * (t - index);
    }
    rgba[i * 4 + 3] = 255;
  });
  return rgba;
}

export function rasterLegend(spec: GeoRasterSpec) {
  const [lo, hi] = spec.domain;
  return spec.colors.map((color, i) => ({
    color,
    label: [
      Number((lo + (hi - lo) * (i / (spec.colors.length - 1))).toPrecision(6)),
      spec.unit,
    ]
      .join(" ")
      .trim(),
  }));
}

export function rasterLayer(
  spec: GeoRasterSpec,
  data: RasterData,
  window?: RasterWindow,
) {
  const image = new ImageData(
    rasterColors(spec, rasterValues(data)),
    data.width,
    data.height,
  );
  return new BitmapLayer({
    id: "analysis-raster",
    image,
    bounds: rasterBounds(spec, window),
    _imageCoordinateSystem:
      spec.coordinate_system.type === "geographic"
        ? COORDINATE_SYSTEM.LNGLAT
        : COORDINATE_SYSTEM.CARTESIAN,
    textureParameters: {
      minFilter: "nearest",
      magFilter: "nearest",
      mipmapFilter: "none",
    },
    opacity: 0.85,
  });
}
