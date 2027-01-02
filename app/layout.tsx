import type { Metadata } from "next";
import { benchmarkId } from "@/lib/benchmark-deployment";
import "./globals.css";

const benchmark = benchmarkId(process.env.VERCEL_URL);

export const metadata: Metadata = {
  title: { default: "PenPal", template: benchmark ? `${benchmark} · %s · PenPal` : "%s · PenPal" },
  description: "A private research workspace with Etta.",
  icons: { icon: { url: "/brand/penpal-mark.jpeg", type: "image/jpeg" } },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
