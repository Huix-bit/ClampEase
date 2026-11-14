import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "ClampEase | Wheel Clamp Management",
  description: "Wheel clamp deployment, payment status, and officer records.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}