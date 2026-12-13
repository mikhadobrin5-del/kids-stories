import { ImageResponse } from "next/og";
import { BRAND } from "@/lib/offers";

export const alt = `${BRAND}: your child, the hero of their own animated movie`;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

// Link preview for WhatsApp, iMessage, Facebook and friends.
export default function OgImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          padding: "70px 80px",
          background: "linear-gradient(135deg, #1a1048 0%, #5b21b6 55%, #ff2e7e 100%)",
          color: "white",
        }}
      >
        <div style={{ display: "flex", fontSize: 34, fontWeight: 700, opacity: 0.85 }}>{BRAND}</div>
        <div style={{ display: "flex", fontSize: 76, fontWeight: 800, lineHeight: 1.05, marginTop: 24, maxWidth: 950 }}>
          Your child, the hero of their own animated movie
        </div>
        <div style={{ display: "flex", marginTop: 36, fontSize: 32, fontWeight: 700 }}>
          <div style={{ display: "flex", background: "white", color: "#ff2e7e", padding: "14px 30px", borderRadius: 999 }}>
            A few photos · Free preview in 2 minutes
          </div>
        </div>
      </div>
    ),
    size,
  );
}
