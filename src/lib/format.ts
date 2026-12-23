const TIME_ZONE = "Asia/Kuala_Lumpur";

export function money(value: number) {
  return Math.round(value * 100) / 100;
}

export function formatRM(amount: number) {
  const fixed = money(amount).toFixed(2);
  const [whole, cents] = fixed.split(".");
  const withCommas = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `RM ${withCommas}.${cents}`;
}

export function formatDate(isoDate: string | null | undefined) {
  if (!isoDate) return "—";
  const [year, month, day] = isoDate.slice(0, 10).split("-").map(Number);
  if (!year || !month || !day) return "—";
  return new Intl.DateTimeFormat("en-MY", {
    timeZone: TIME_ZONE,
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(new Date(Date.UTC(year, month - 1, day, 4, 0, 0)));
}

export function formatDateTime(iso: string | null | undefined) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-MY", {
    timeZone: TIME_ZONE,
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

export function todayInKualaLumpur(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** localhost, loopback and private LAN hosts: fine for a laptop demo, never for a hosted QR. */
function isLocalHost(url: string) {
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host.endsWith(".local") || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0$|\[?::1\]?$)/.test(host);
  } catch {
    return true;
  }
}

/**
 * The public base URL for QR labels, driver links and auth/Stripe redirects.
 * NEXT_PUBLIC_APP_URL wins when set. On Vercel a localhost or LAN value (copied from
 * .env.example or a laptop demo) is ignored, and the deployment's own domain is used:
 * the production domain in Production, the stable branch URL in Preview.
 */
export function appUrl() {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/$/, "") || "";
  const onVercel = Boolean(process.env.VERCEL_ENV);
  if (configured && !(onVercel && isLocalHost(configured))) return configured;
  if (onVercel) {
    const host = process.env.VERCEL_ENV === "production"
      ? process.env.VERCEL_PROJECT_PRODUCTION_URL
      : process.env.VERCEL_BRANCH_URL || process.env.VERCEL_URL;
    if (host) return `https://${host.replace(/^https?:\/\//, "").replace(/\/$/, "")}`;
  }
  return configured || "http://localhost:3000";
}
