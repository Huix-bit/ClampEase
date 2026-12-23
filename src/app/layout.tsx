import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./design-tokens.css";
import "./globals.css";
import { appUrl } from "@/lib/format";

const geistSans = Geist({ subsets: ["latin"], variable: "--font-geist-sans", display: "swap" });
const geistMono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono", display: "swap" });

const TITLE = "ClampEase | Wheel Clamp Management";
const DESCRIPTION = "Wheel clamp deployment, payment status, and officer records.";

// Icons and the Open Graph image come from the file conventions in this folder
// (favicon.ico, icon.png, apple-icon.png, opengraph-image.png).
export const metadata: Metadata = {
  metadataBase: new URL(appUrl()),
  title: TITLE,
  description: DESCRIPTION,
  applicationName: "ClampEase",
  openGraph: { type: "website", siteName: "ClampEase", title: TITLE, description: DESCRIPTION },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
