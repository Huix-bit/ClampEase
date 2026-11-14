export class OpError extends Error {
  code?: string;

  constructor(message: string, code?: string) {
    super(message);
    this.name = "OpError";
    this.code = code;
  }
}

export function rethrowIfRedirect(error: unknown): void {
  if (typeof error === "object" && error !== null && "digest" in error) {
    const digest = String((error as { digest?: string }).digest);
    if (digest.startsWith("NEXT_REDIRECT")) throw error;
  }
}
