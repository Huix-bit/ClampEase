import { ArrowRight, LockKeyhole, QrCode, ShieldCheck } from "lucide-react";
import Link from "next/link";

export default function HomePage() {
  return (
    <>
      <header className="site-header">
        <Link className="brand" href="/" aria-label="ClampEase home">
          <span className="brand-mark" aria-hidden="true"><ShieldCheck size={19} /></span>
          <span>ClampEase</span>
        </Link>
        <span className="header-note">Wheel clamp management</span>
      </header>

      <main className="home-main">
        <section className="intro" aria-labelledby="page-title">
          <div>
            <p className="eyebrow">Operations portal</p>
            <h1 id="page-title">Wheel clamp records, in one place.</h1>
            <p className="intro-copy">
              Manage deployments, review payment status, and keep a clear record of every clamp release.
            </p>
          </div>
          <div className="system-state">
            <span className="state-dot" aria-hidden="true" />
            <div>
              <p className="state-title">Prototype environment</p>
              <p className="state-copy">Payments and hardware events are simulated until connected.</p>
            </div>
          </div>
        </section>

        <section className="portal-grid" aria-label="Choose a portal">
          <article className="portal-panel">
            <span className="panel-icon" aria-hidden="true"><LockKeyhole size={20} /></span>
            <h2>Officer portal</h2>
            <p>Sign in to manage clamp deployments, payments, alerts, and physical-removal records.</p>
            <a className="action-link" href="/admin/login">
              Officer sign in <ArrowRight size={17} aria-hidden="true" />
            </a>
          </article>

          <article className="portal-panel driver-panel">
            <span className="panel-icon" aria-hidden="true"><QrCode size={20} /></span>
            <h2>Driver payment</h2>
            <p>Open the secure payment session using the QR code attached to your wheel clamp.</p>
            <div className="driver-note">
              <ShieldCheck size={16} aria-hidden="true" />
              <span>Your vehicle details are shown only after registration verification.</span>
            </div>
          </article>
        </section>

        <footer className="home-footer">
          <span>ClampEase academic prototype</span>
          <span>Payment does not unlock or release a physical clamp.</span>
        </footer>
      </main>
    </>
  );
}