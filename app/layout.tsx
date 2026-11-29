import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "PenPal",
  description: "A private research workspace with Etta.",
  icons: { icon: "/penpal-mark.png" },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
