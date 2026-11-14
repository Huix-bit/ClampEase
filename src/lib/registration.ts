export function displayRegistration(input: string) {
  return input.trim().toUpperCase().replace(/\s+/g, " ");
}

export function normaliseRegistration(input: string) {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function normalisePhone(input: string) {
  return input.trim().replace(/[\s-]/g, "");
}

export function isPhone(input: string) {
  return /^\+?[0-9]{9,15}$/.test(normalisePhone(input));
}

export function isEmail(input: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.trim());
}

export function cleanText(input: string) {
  return input.replace(/[\u0000-\u001F\u007F]/g, "").trim();
}
