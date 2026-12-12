import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "PenPal", template: "%s · PenPal" },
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
