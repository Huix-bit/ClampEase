"use client";

import { Download, Printer } from "lucide-react";

/** Print/download the clamp's fixed driver QR; the printed label carries the Clamp ID under the code. */
export default function QrActions({ image, clampCode, payUrl }: { image: string; clampCode: string; payUrl: string }) {
  function printQr() {
    const printWindow = window.open("", "_blank", "width=520,height=680");
    if (!printWindow) return;
    const doc = printWindow.document;
    doc.title = `${clampCode} driver QR`;
    const figure = doc.createElement("figure");
    figure.style.cssText = "margin:40px auto;text-align:center;font-family:Arial,sans-serif";
    const imageElement = doc.createElement("img");
    imageElement.src = image;
    imageElement.alt = `Driver QR code for ${clampCode}`;
    imageElement.style.cssText = "width:320px;height:320px;display:block;margin:0 auto";
    const code = doc.createElement("figcaption");
    code.textContent = clampCode;
    code.style.cssText = "font-size:28px;font-weight:700;letter-spacing:2px;margin-top:8px";
    const hint = doc.createElement("p");
    hint.textContent = `Scan to pay, or visit ${payUrl} and enter this Clamp ID`;
    hint.style.cssText = "font-size:14px;margin:6px 0 0";
    figure.append(imageElement, code, hint);
    doc.body.append(figure);
    imageElement.onload = () => {
      printWindow.focus();
      printWindow.print();
    };
  }

  return (
    <div className="qr-actions">
      <a className="small-action qr-download" href={image} download={`${clampCode}-driver-qr.png`}><Download size={15} /> Download PNG</a>
      <button className="small-action qr-download" type="button" onClick={printQr}><Printer size={15} /> Print label</button>
    </div>
  );
}
