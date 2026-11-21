import { describe, expect, it } from "vitest";
import {
  accuracyGeometry, accuracyScale, batchGrid, codingTagline, kappaForestScale, kappaPosition,
  kappaTrack, LANDIS_KOCH_BANDS, scalePosition,
} from "../../src/presentation/lib/fieldCharts";

describe("Field Instrument chart display", () => {
  it("plots accepted, rejected and missing scores in iteration order", () => {
    const plot = accuracyGeometry([
      { accuracy: 0.5, accepted: true },
      { accuracy: 0.25, accepted: false },
      { accuracy: null, accepted: false },
      { accuracy: 1, accepted: true },
    ], 0.75, { left: 10, right: 70, top: 20, bottom: 100 });
    expect(plot.points).toEqual([
      { index: 0, x: 10, y: 60, accepted: true },
      { index: 1, x: 30, y: 80, accepted: false },
      { index: 3, x: 70, y: 20, accepted: true },
    ]);
    expect(plot.acceptedLine).toBe("10,60 70,60 70,20");
    expect(plot.targetY).toBe(40);
  });

  it("holds the best accepted accuracy through trailing rejections and accepted ties", () => {
    const plot = accuracyGeometry([
      { accuracy: 0.5, accepted: true },
      { accuracy: 0.5, accepted: true },
      { accuracy: 0.75, accepted: false },
      { accuracy: 1, accepted: true },
      { accuracy: 0.75, accepted: false },
    ], 0.75, { left: 10, right: 90, top: 20, bottom: 100 });
    expect(plot.acceptedLine).toBe("10,60 70,60 70,20 90,20");
  });

  it("centers a single version and keeps an empty series empty", () => {
    const bounds = { left: 10, right: 70, top: 20, bottom: 100 };
    expect(accuracyGeometry([{ accuracy: 0, accepted: true }], 1, bounds).points[0]).toMatchObject({ x: 40, y: 100 });
    expect(accuracyGeometry([], 0.8, bounds).acceptedLine).toBe("");
  });

  it("includes the configured target and every measured iteration in the accuracy scale", () => {
    expect(accuracyScale([{ accuracy: 0.88 }, { accuracy: null }, { accuracy: 0.94 }], 0.92))
      .toEqual({ min: 0.8, ticks: [0.8, 0.85, 0.9, 0.95, 1] });
    expect(accuracyScale([{ accuracy: 0.02 }], 0.92)).toEqual({ min: 0, ticks: [0, 0.25, 0.5, 0.75, 1] });
    expect(accuracyScale([{ accuracy: null }], 0.92).min).toBe(0);
  });

  it("maps negative and positive κ to the same scale and lays out the Landis & Koch bands", () => {
    expect(kappaPosition(-1)).toBe(0);
    expect(kappaPosition(0)).toBe(50);
    expect(kappaPosition(0.6)).toBe(80);
    expect(kappaPosition(1)).toBe(100);
    expect(scalePosition(4, 0, 1)).toBe(100);
    expect(LANDIS_KOCH_BANDS.map(({ end }) => scalePosition(end, 0, 1))).toEqual([20, 40, 60, 80, 100]);
  });

  it("zooms the forest to include the lowest plotted interval and the configured minimum", () => {
    const estimates = [{ kappa: 0.9, ciLow: 0.85 }, { kappa: null, ciLow: -1 }];
    expect(kappaForestScale(estimates, 0.95)).toEqual({ min: 0.8, ticks: [0.8, 0.9, 1] });
    expect(kappaForestScale(estimates, 0.6)).toEqual({ min: 0.5, ticks: [0.5, 0.75, 1] });
    expect(kappaForestScale([{ kappa: -0.8, ciLow: -1 }], 0.6)).toEqual({ min: -1, ticks: [-1, 0, 1] });
    expect(kappaForestScale([], 0.6)).toEqual({ min: 0.5, ticks: [0.5, 0.75, 1] });
  });

  it("clips intervals across the Poor cap and the positive track without moving the κ marker", () => {
    const estimate = { kappa: -0.5, ciLow: -0.75, ciHigh: 0.25 };
    expect(kappaTrack(estimate, -1, 0)).toEqual({ point: 50, interval: { low: 25, high: 100 } });
    expect(kappaTrack(estimate, 0, 1)).toEqual({ point: null, interval: { low: 0, high: 25 } });
    expect(kappaTrack({ kappa: 0.5, ciLow: 0.25, ciHigh: 0.75 }, -1, 0)).toEqual({ point: null, interval: null });
  });

  it("renders every planned batch and distinguishes observed sources, rules and unknown results", () => {
    expect(batchGrid(6, [
      { sources: ["on_device", "rule"] }, { sources: ["in_cloud"] },
      { sources: ["in_cloud", "on_device"] }, { sources: ["rule"] }, { sources: [] },
    ])).toEqual(["device", "cloud", "mixed", "rule", "unknown", "pending"]);
    expect(batchGrid(0, [])).toEqual([]);
  });

  it("reserves the offline device claim for device evidence or a running guarded route", () => {
    expect(codingTagline(["device", "rule"], false, false)).toBe("Coded on this device. Even with the Wi-Fi off.");
    expect(codingTagline(["pending"], true, false)).toBe("Coded on this device. Even with the Wi-Fi off.");
    expect(codingTagline(["mixed"], false, false)).toBe("Demo answers go to the cloud stand-in. Real answers never do.");
    expect(codingTagline([], false, true)).toBe("Demo answers go to the cloud stand-in. Real answers never do.");
    expect(codingTagline(["device", "unknown"], false, false)).toBe("Track coding progress and review flagged answers.");
  });
});
