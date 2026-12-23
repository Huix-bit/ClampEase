import Image from "next/image";

/**
 * The official ClampEase logo (navy and yellow), served from public/brand/.
 * - horizontal: emblem beside the wordmark, for headers and footers
 * - stacked: the original layout, emblem above the wordmark
 * - emblem: the mark on its own, for tight spaces such as the staff sidebar
 * The intrinsic width and height keep the aspect ratio; CSS sets only the height.
 */
const LOGOS = {
  horizontal: { src: "/brand/clampease-logo-horizontal.png", width: 954, height: 240 },
  stacked: { src: "/brand/clampease-logo.png", width: 720, height: 604 },
  emblem: { src: "/brand/clampease-emblem.png", width: 541, height: 512 },
} as const;

export type BrandLogoVariant = keyof typeof LOGOS;

export default function BrandLogo({
  variant = "horizontal",
  className,
  alt = "ClampEase",
  priority = false,
}: {
  variant?: BrandLogoVariant;
  className?: string;
  /** Pass "" when visible text next to the logo already names ClampEase. */
  alt?: string;
  priority?: boolean;
}) {
  const logo = LOGOS[variant];
  return (
    <Image
      src={logo.src}
      width={logo.width}
      height={logo.height}
      alt={alt}
      priority={priority}
      sizes={variant === "stacked" ? "240px" : variant === "emblem" ? "48px" : "160px"}
      className={className ? `brand-logo brand-logo-${variant} ${className}` : `brand-logo brand-logo-${variant}`}
    />
  );
}
