"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

const REFRESH_MS = 15000;

/**
 * Re-renders the Alerts page from the server every 15 s while the tab is visible,
 * so tamper alerts and assistance requests recorded by a device (signed
 * /api/device/event -> ingest_device_event) appear without a manual reload. It only
 * re-reads what the server already stores; it never creates or changes an alert.
 * Skipped while someone is typing in a field, and once more when the tab is shown.
 */
export default function AlertsAutoRefresh() {
  const router = useRouter();

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      const active = document.activeElement;
      if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement) return;
      router.refresh();
    };
    const timer = setInterval(refresh, REFRESH_MS);
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [router]);

  return <p className="section-note">New device alerts appear automatically (checked every 15 seconds).</p>;
}
