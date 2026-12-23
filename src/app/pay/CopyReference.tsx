"use client";

import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";

/** Copies the payment reference; the result is announced politely. */
export default function CopyReference({ value }: { value: string }) {
  const [result, setResult] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    if (result === "idle") return;
    const timer = setTimeout(() => setResult("idle"), 2500);
    return () => clearTimeout(timer);
  }, [result]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setResult("copied");
    } catch {
      setResult("failed");
    }
  }

  return (
    <>
      <button type="button" className="copy-ref" onClick={copy}>
        {result === "copied" ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
        <span>{result === "copied" ? "Copied" : "Copy"}</span><span className="visually-hidden"> payment reference</span>
      </button>
      <span className="visually-hidden" role="status">
        {result === "copied" ? "Payment reference copied" : result === "failed" ? "Could not copy. Select the reference and copy it manually." : ""}
      </span>
    </>
  );
}
