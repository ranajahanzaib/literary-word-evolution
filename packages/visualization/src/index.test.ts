import { describe, expect, it } from "vitest";
import { chartScale, radialPosition } from "./index";

describe("visualization scales", () => {
  it("places radial nodes in the existing order", () => {
    expect(radialPosition(0, 4).x).toBeCloseTo(280);
    expect(radialPosition(0, 4).y).toBeCloseTo(59);
    expect(radialPosition(1, 4).x).toBeCloseTo(458);
    expect(radialPosition(0, 1).y).toBeCloseTo(59);
  });

  it("preserves linear and logarithmic chart endpoints", () => {
    const linear = chartScale(100, 300, 20, false);
    const logarithmic = chartScale(100, 300, 20, true);
    expect(linear(50)).toBeCloseTo(160);
    expect(logarithmic(0)).toBeCloseTo(300);
    expect(logarithmic(100)).toBeCloseTo(20);
    expect(logarithmic(-1)).toBeCloseTo(300);
    expect(chartScale(0, 300, 20, false)(0)).toBeCloseTo(300);
  });
});
