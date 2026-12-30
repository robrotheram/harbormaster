import { expect, test } from "vitest";
import type { GeoRasterSpec, DataPage } from "./api";
import {
  gridPosition,
  rasterBounds,
  rasterColors,
  rasterLegend,
  rasterValues,
} from "./geo-raster";
import { chartOptions } from "@rendering/chart-options";
const spec: GeoRasterSpec = {
  geometry: "raster",
  coordinate_system: { type: "geographic", crs: "EPSG:4326" },
  view: { mode: "map" },
  encoding: { x: "col", y: "row", value: "temperature" },
  width: 400,
  height: 200,
  bounds: [-20, 10, 20, 30],
  domain: [0, 10],
  colors: ["#000000", "#ff0000", "#ffffff"],
  unit: "K",
};
test("north-up raster windows use outer bounds and Web Mercator coordinates", () => {
  expect(gridPosition(spec, -20, 30)).toEqual([0, 0]);
  expect(
    rasterBounds(spec, { x: 100, y: 50, width: 200, height: 100 }),
  ).toEqual([-10, 15, 10, 25]);
  const projected: GeoRasterSpec = {
    ...spec,
    coordinate_system: { type: "projected", crs: "EPSG:3857" },
    bounds: [-20037508.342789244, 0, 20037508.342789244, 20037508.342789244],
  };
  const [west, south, east, north] = rasterBounds(projected, {
    x: 200,
    y: 0,
    width: 100,
    height: 100,
  });
  expect(west).toBeCloseTo(0);
  expect(east).toBeCloseTo(90);
  expect(north).toBeCloseTo(85.051129);
  expect(south).toBeCloseTo(66.51326);
  expect(gridPosition(projected, east, south)[1]).toBeCloseTo(100);
});
test("maps valid zero, interpolates stops and leaves NaN transparent", () => {
  const values = rasterValues({
    width: 2,
    height: 1,
    float32_le: "AADAPwAAwH8=",
  });
  expect(values[0]).toBe(1.5);
  expect(values[1]).toBeNaN();
  expect([...rasterColors(spec, Float32Array.of(0, 2.5, 5, 11, NaN))]).toEqual([
    0, 0, 0, 255, 128, 0, 0, 255, 255, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0,
    0,
  ]);
  expect(rasterLegend(spec)[1]).toEqual({ color: "#ff0000", label: "5 K" });
  expect(() =>
    rasterValues({ width: 4, height: 1, float32_le: "AADAPwAAwH8=" }),
  ).toThrow();
});
test("observation bins expose exact intervals and include the maximum", () => {
  const data: DataPage = {
    columns: [],
    rows: [
      [0, 5, 0],
      [5, 10, 37],
    ],
    next_cursor: null,
    truncated: false,
    sampled: false,
    has_more: false,
  };
  expect(
    chartOptions(
      {
        chart_type: "histogram",
        bins: 2,
        encoding: { x: { field: "energy", type: "quantitative" } },
      },
      data,
    ),
  ).toMatchObject({
    xAxis: { data: ["[0, 5)", "[5, 10]"] },
    series: [{ data: [0, 37] }],
  });
});
