import type { ReactElement } from "react";

// Sorta's original brand mark (recovered from the pre-rewrite sorta-local
// project on Avary's Mac: out/brand/sorta-mark-v3.svg, Oct 2026): three pill
// bars descending in length — gold #1 row, two cream rows below — on flat
// deep navy #1d243d. Geometry below is the SVG's own (360-unit viewBox),
// scaled to whatever size the route renders.
export function sortaIconArt(size: number): ReactElement {
  const s = size / 360;
  const px = (value: number) => Math.round(value * s * 100) / 100;

  const bar = (width: number, background: string) => ({
    width: px(width),
    height: px(38),
    background,
    borderRadius: px(19),
    display: "flex" as const,
  });

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        alignItems: "flex-start",
        background: "#1d243d",
        paddingLeft: px(82),
        gap: px(34),
      }}
    >
      <div style={bar(196, "#f3ca72")} />
      <div style={bar(148, "#f5f0e5")} />
      <div style={bar(100, "#f5f0e5")} />
    </div>
  );
}
