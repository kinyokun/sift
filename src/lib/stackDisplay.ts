/** Keep grid badges, tooltips and the viewer strip in sync. */
export const stackDisplay = {
  burst: { icon: "stack", label: "burst", toggle: "stackPhotos" },
  timelapse: { icon: "timelapse", label: "timelapse", toggle: "stackTimelapse" },
  bracket: { icon: "stack", label: "bracket", toggle: "stackSeries" },
  pixelshift: { icon: "shift", label: "pixelShift", toggle: "stackSeries" },
} as const;
