import type { ReactElement } from "react";

// Sorta's app-icon artwork: a three-bar podium (sky / gold / blue) on the
// polished dark-navy background. Drawn with plain flexbox + gradients so
// next/og renders it crisply at any size; shared by icon.tsx (512) and
// apple-icon.tsx (180). Design reference: ~/workspace/sorta-icon (PIL render).
export function sortaIconArt(size: number): ReactElement {
  const s = size / 512;
  const px = (value: number) => Math.round(value * s * 100) / 100;

  const bar = (height: number, background: string) => ({
    width: px(95),
    height: px(height),
    background,
    borderRadius: `${px(14)}px ${px(14)}px 0 0`,
  });

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "flex-end",
        background: "linear-gradient(180deg, #12264a 0%, #040816 100%)",
        paddingBottom: px(58),
        position: "relative",
      }}
    >
      <div
        style={{
          position: "absolute",
          left: px(70),
          top: px(150),
          width: px(372),
          height: px(300),
          background:
            "radial-gradient(ellipse at center, rgba(56,130,246,0.38) 0%, rgba(56,130,246,0) 68%)",
          display: "flex",
        }}
      />
      <div style={{ display: "flex", alignItems: "flex-end", gap: px(23) }}>
        <div style={bar(164, "linear-gradient(180deg, #60c4ff 0%, #1d84e0 100%)")} />
        <div style={bar(240, "linear-gradient(180deg, #ffd94d 0%, #f5b218 100%)")} />
        <div style={bar(123, "linear-gradient(180deg, #6e98ff 0%, #2f5fe0 100%)")} />
      </div>
      <div
        style={{
          width: px(400),
          height: px(28),
          background: "linear-gradient(180deg, #2c4a80 0%, #1a2e54 100%)",
          borderTop: `${px(5)}px solid #facc15`,
          borderRadius: px(12),
          display: "flex",
        }}
      />
    </div>
  );
}
