import { ArrowRight, CircleCheck, LockKeyhole, QrCode, ShieldCheck, Wrench } from "lucide-react";
import Link from "next/link";
import type { CSSProperties } from "react";
import BrandLogo from "./BrandLogo";
import HeroParallax from "./HeroParallax";
import styles from "./landing.module.css";

/** Parallax depth per headline line, in px of travel at the hero's edge. */
const depth = (px: number) => ({ "--depth": px }) as CSSProperties;

const LIFECYCLE = [
  { label: "Available", note: "Registered, not yet fitted" },
  { label: "Locked", note: "Officer records the physical LOCK" },
  { label: "Paid — awaiting removal", note: "Payment verified; clamp stays on" },
  { label: "Released", note: "Officer confirms manual removal" },
];

export default function HomePage() {
  return (
    <div className={styles.page}>
      <div className={styles.backdrop} aria-hidden="true">
        <span className={styles.grid} />
        <span className={`${styles.glow} ${styles.glowA}`} />
        <span className={`${styles.glow} ${styles.glowB}`} />
      </div>

      <header className={styles.header}>
        <Link className="brand" href="/" aria-label="ClampEase home">
          <BrandLogo className={styles.headerLogo} priority />
        </Link>
        <span className={styles.headerNote}>Wheel clamp management</span>
      </header>

      <main className={styles.main}>
        <HeroParallax className={styles.hero} labelledBy="page-title">
          <div className={styles.heroCopy}>
            <p className={styles.eyebrow}>
              <span className={styles.pulse} aria-hidden="true" />
              Operations portal
            </p>
            <h1 id="page-title" className={styles.title}>
              <span className={styles.line} style={depth(6)}>Wheel clamp</span>
              <span className={styles.line} style={depth(12)}>records,</span>
              <span className={`${styles.line} ${styles.accent}`} style={depth(20)}>in one place.</span>
            </h1>
            <p className={styles.lead}>
              Manage deployments, review payment status, and keep a clear record of every clamp release.
            </p>
            <div className={styles.actions}>
              <Link className={styles.primary} href="/admin/login">
                Officer sign in <ArrowRight size={17} aria-hidden="true" />
              </Link>
              <a className={styles.secondary} href="#driver-payment">How driver payment works</a>
            </div>
          </div>

          <aside className={styles.statusCard} aria-label="Clamp lifecycle">
            <div className={styles.statusHead}>
              <span className={styles.stateDot} aria-hidden="true" />
              <div>
                <p className={styles.statusTitle}>Clamp lifecycle</p>
                <p className={styles.statusCopy}>Every step is recorded, from deployment to officer-confirmed release.</p>
              </div>
            </div>
            <ol className={styles.lifecycle}>
              {LIFECYCLE.map((step, index) => (
                <li key={step.label} style={{ "--i": index } as CSSProperties}>
                  <span className={styles.stepIndex} aria-hidden="true">{index + 1}</span>
                  <span>
                    <strong>{step.label}</strong>
                    <small>{step.note}</small>
                  </span>
                </li>
              ))}
            </ol>
          </aside>
        </HeroParallax>

        <section className={styles.portals} aria-label="Choose a portal">
          <article className={styles.panel}>
            <span className={styles.panelIcon} aria-hidden="true"><LockKeyhole size={20} /></span>
            <h2>Officer portal</h2>
            <p>Sign in to manage clamp deployments, payments, alerts, and physical-removal records.</p>
            <Link className={styles.panelLink} href="/admin/login">
              Officer sign in <ArrowRight size={17} aria-hidden="true" />
            </Link>
          </article>

          <article className={styles.panel} id="driver-payment">
            <span className={styles.panelIcon} aria-hidden="true"><QrCode size={20} /></span>
            <h2>Driver payment</h2>
            <p>Open the secure payment session using the QR code attached to your wheel clamp.</p>
            <div className={styles.driverNote}>
              <ShieldCheck size={16} aria-hidden="true" />
              <span>Your vehicle details are shown only after registration verification.</span>
            </div>
          </article>
        </section>

        <ul className={styles.facts} aria-label="Safeguards">
          <li><CircleCheck size={16} aria-hidden="true" /> Staff records are protected by row-level security</li>
          <li><QrCode size={16} aria-hidden="true" /> Each clamp has its own expiring payment session</li>
          <li><Wrench size={16} aria-hidden="true" /> Release is always a manual, officer-confirmed step</li>
        </ul>

        <footer className={styles.footer}>
          <span className={styles.footerBrand}>
            <BrandLogo className={styles.footerLogo} alt="" />
            <span>ClampEase wheel clamp management</span>
          </span>
          <span>Payment does not unlock or release a physical clamp.</span>
        </footer>
      </main>
    </div>
  );
}
