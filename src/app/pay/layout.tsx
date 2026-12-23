import type { Metadata } from "next";
import type { ReactNode } from "react";

/** Driver payment pages are personal and short-lived: never index them. */
export const metadata: Metadata = {
  title: "Driver payment | ClampEase",
  robots: { index: false, follow: false },
};

export default function PayLayout({ children }: { children: ReactNode }) {
  return children;
}
