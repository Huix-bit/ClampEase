import Link from "next/link";
import Image from "next/image";
import { notFound } from "next/navigation";
import QRCode from "qrcode";
import { ArrowLeft } from "lucide-react";
import { requireOfficer } from "@/lib/auth";
import { clampDetail, clampQrUrl } from "@/lib/queries";
import AdminNavigation from "../../../AdminNavigation";
import QrActions from "../../QrActions";
import RotateQrForm from "./RotateQrForm";

/** ADMIN only: the clamp's fixed driver QR label (Migration 017). Officers get a 404. */
export default async function ClampQrLabelPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const officer = await requireOfficer();
  if (officer.role !== "ADMIN") notFound();
  const [detail, qr] = await Promise.all([clampDetail(id), clampQrUrl(id)]);
  if (!detail) notFound();
  const image = qr.url ? await QRCode.toDataURL(qr.url, { width: 320, margin: 2, errorCorrectionLevel: "M" }) : null;
  const code = detail.clamp.clampCode;

  return (
    <main className="admin-page">
      <header className="admin-header"><Link className="brand" href="/admin/dashboard"><span className="brand-mark">CE</span>ClampEase</Link><span className="admin-role">{officer.fullName}</span></header>
      <AdminNavigation active="inventory" isAdmin />
      <div className="admin-main form-page-main">
        <Link className="back-link" href="/admin/clamps/inventory"><ArrowLeft size={15} /> Clamp inventory</Link>
        <div className="admin-title-row"><div><p className="eyebrow">Driver QR label</p><h1>{code}</h1></div></div>
        <section className="admin-section qr-section">
          {image ? <>
            <figure className="qr-label">
              <Image className="qr-image" src={image} alt={`Driver QR for ${code}`} width={240} height={240} unoptimized />
              <figcaption>{code}</figcaption>
            </figure>
            <p className="qr-caption">This QR is fixed to the clamp and reused for every deployment. It only opens a plate check; fine details appear when the plate matches the vehicle the clamp is currently locked on.</p>
            <QrActions image={image} clampCode={code} />
            <p className="qr-caption">Link: <code className="qr-link">{qr.url}</code></p>
          </> : <p className="empty-state">{qr.unavailable ? "Clamp QR codes require Migration 017. No local data was used." : "This clamp has no driver QR yet. Issue one below, then print and attach it."}</p>}
        </section>
        {!qr.unavailable && <section className="admin-section lock-section">
          <div className="section-heading"><div><h2>{image ? "Rotate QR" : "Issue QR"}</h2></div></div>
          <p className="lock-context">{image ? "Rotate if the label is lost, damaged or copied. The old QR stops working immediately and the change is audited." : "Issuing a QR is audited."}</p>
          <RotateQrForm clampId={id} hasQr={Boolean(image)} />
        </section>}
      </div>
    </main>
  );
}
