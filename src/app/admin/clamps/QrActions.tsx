"use client";

import { Download, Printer } from "lucide-react";

export default function QrActions({ image, clampCode }: { image: string; clampCode: string }) {
  function printQr() {
    const printWindow = window.open("", "_blank", "width=520,height=640");
    if (!printWindow) return;
    const imageElement = printWindow.document.createElement("img");
    imageElement.src = image;
    imageElement.alt = `Driver QR code for ${clampCode}`;
    imageElement.style.width = "320px";
    imageElement.style.height = "320px";
    imageElement.style.display = "block";
    imageElement.style.margin = "40px auto";
    printWindow.document.body.append(imageElement);
    imageElement.onload = () => {
      printWindow.focus();
      printWindow.print();
    };
  }

  return (
    <div className="qr-actions">
      <a className="small-action qr-download" href={image} download={`${clampCode}-driver-qr.png`}><Download size={15} /> Download PNG</a>
      <button className="small-action qr-download" type="button" onClick={printQr}><Printer size={15} /> Print QR</button>
    </div>
  );
}