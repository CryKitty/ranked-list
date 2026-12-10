import { ImageResponse } from "next/og";

import { sortaIconArt } from "@/lib/sorta-icon-art";

export const size = { width: 512, height: 512 };
export const contentType = "image/png";

export default function Icon() {
  return new ImageResponse(sortaIconArt(512), { ...size });
}
