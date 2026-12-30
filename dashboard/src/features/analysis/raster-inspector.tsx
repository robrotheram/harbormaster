import { useEffect, useState } from "react";
import {
  Marker,
  type Map as MapLibreMap,
  type MapMouseEvent,
} from "maplibre-gl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { GeoRasterSpec, RasterData, RasterWindow } from "./api";
import {
  gridPosition,
  rasterBounds,
  rasterValues,
  type LoadWindow,
} from "./geo-raster";
import type { XY } from "./geo-geometry";

export function useRasterDetail(
  spec?: GeoRasterSpec,
  data?: RasterData,
  map?: MapLibreMap,
  load?: LoadWindow,
) {
  const [detail, setDetail] = useState<{
    window: RasterWindow;
    data: RasterData;
    source: RasterData;
    load: LoadWindow;
  }>();
  const [status, setStatus] = useState("");
  useEffect(() => {
    if (
      !spec ||
      !data ||
      !map ||
      !load ||
      (data.width === spec.width && data.height === spec.height)
    )
      return;
    let pending: AbortController | undefined;
    const reset = () => {
      pending?.abort();
      setDetail(undefined);
      setStatus("");
    };
    const update = () => {
      reset();
      const b = map.getBounds();
      const [left, top] = gridPosition(spec, b.getWest(), b.getNorth());
      const [right, bottom] = gridPosition(spec, b.getEast(), b.getSouth());
      const x = Math.max(0, Math.floor(left)),
        y = Math.max(0, Math.floor(top));
      const width = Math.min(spec.width, Math.ceil(right)) - x,
        height = Math.min(spec.height, Math.ceil(bottom)) - y;
      if (
        width <= 0 ||
        height <= 0 ||
        (width === spec.width && height === spec.height)
      )
        return;
      const window = { x, y, width, height };
      const controller = new AbortController();
      pending = controller;
      setStatus("Loading detail…");
      load(window, controller.signal)
        .then((page) => {
          if (controller.signal.aborted) return;
          if (!page.raster) throw new Error("Missing raster");
          setDetail({ window, data: page.raster, source: data, load });
          setStatus(
            width > page.raster.width || height > page.raster.height
              ? "Cell averages"
              : "Source pixels",
          );
        })
        .catch(() => {
          if (!controller.signal.aborted)
            setStatus("Detail unavailable. Showing the overview.");
        });
    };
    update();
    map.on("movestart", reset);
    map.on("moveend", update);
    return () => {
      pending?.abort();
      map.off("movestart", reset);
      map.off("moveend", update);
    };
  }, [map, spec, data, load]);
  return {
    detail:
      detail && detail.source === data && detail.load === load
        ? detail
        : undefined,
    status,
  };
}

export function RasterInspector({
  spec,
  map,
  data,
  load,
  status,
}: {
  spec: GeoRasterSpec;
  map?: MapLibreMap;
  data: RasterData;
  load: LoadWindow;
  status: string;
}) {
  const [pixel, setPixel] = useState<XY>();
  const [result, setResult] = useState("");
  const [column, setColumn] = useState("");
  const [row, setRow] = useState("");
  const overview = data.width < spec.width || data.height < spec.height;
  useEffect(() => {
    if (!map) return;
    const select = ({ lngLat }: MapMouseEvent) => {
      const [x, y] = gridPosition(spec, lngLat.lng, lngLat.lat).map(Math.floor);
      if (x < 0 || y < 0 || x >= spec.width || y >= spec.height) return;
      setColumn(String(x));
      setRow(String(y));
      setPixel([x, y]);
    };
    map.on("click", select);
    return () => {
      map.off("click", select);
    };
  }, [spec, map]);
  useEffect(() => {
    if (!map || !pixel) return;
    const [x, y] = pixel;
    const [lng, , , lat] = rasterBounds(spec, {
      x: x + 0.5,
      y: y + 0.5,
      width: 0,
      height: 0,
    });
    const el = document.createElement("div");
    el.className =
      "pointer-events-none size-3 rounded-full border-2 border-white ring-2 ring-black";
    const marker = new Marker({ element: el }).setLngLat([lng, lat]).addTo(map);
    if (!map.getBounds().contains([lng, lat])) map.panTo([lng, lat]);
    return () => {
      marker.remove();
    };
  }, [spec, map, pixel]);
  useEffect(() => {
    if (!pixel) return;
    const [x, y] = pixel;
    const controller = new AbortController();
    async function inspect() {
      setResult("Reading pixel…");
      try {
        const value = overview
          ? rasterValues(
              (await load({ x, y, width: 1, height: 1 }, controller.signal))
                .raster,
            )[0]
          : rasterValues(data)[y * data.width + x];
        if (!controller.signal.aborted)
          setResult(
            Number.isFinite(value)
              ? [Number(value.toPrecision(7)), spec.unit].join(" ").trim()
              : "No data",
          );
      } catch {
        if (!controller.signal.aborted) setResult("Pixel unavailable");
      }
    }
    void inspect();
    return () => controller.abort();
  }, [pixel, data, load, overview, spec.unit]);
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
        <span className="font-medium [overflow-wrap:anywhere]">
          {spec.encoding.value}
          {spec.unit && ` (${spec.unit})`}
        </span>
        <span className="inline-flex items-center gap-2">
          {spec.domain[0]}
          <span
            className="h-2.5 w-28 rounded-sm"
            aria-hidden="true"
            style={{
              backgroundImage: `linear-gradient(to right,${spec.colors.join(",")})`,
            }}
          />
          {spec.domain[1]}
        </span>
        <span className="text-muted-foreground">
          {spec.width} × {spec.height} · {spec.coordinate_system.crs}
        </span>
        <span role="status" className="text-muted-foreground">
          {status || (overview ? "Cell averages" : "Source pixels")}
        </span>
      </div>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setPixel([Number(column), Number(row)]);
        }}
      >
        <label className="grid gap-1">
          Column
          <Input
            className="w-22"
            type="number"
            required
            min={0}
            max={spec.width - 1}
            value={column}
            onChange={(e) => {
              setColumn(e.target.value);
              setPixel(undefined);
            }}
          />
        </label>
        <label className="grid gap-1">
          Row
          <Input
            className="w-22"
            type="number"
            required
            min={0}
            max={spec.height - 1}
            value={row}
            onChange={(e) => {
              setRow(e.target.value);
              setPixel(undefined);
            }}
          />
        </label>
        <Button type="submit" variant="outline" disabled={!map}>
          Inspect
        </Button>
        <output className="py-2 tabular-nums [overflow-wrap:anywhere]">
          {pixel
            ? result
            : "Select a pixel on the map or enter its column and row."}
        </output>
      </form>
    </>
  );
}
