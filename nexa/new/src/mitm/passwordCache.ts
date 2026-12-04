// Module-scoped password cache (not exposed on globalThis).
// Cleared automatically when the MITM proxy is stopped.
let cachedPassword: string | null = null;
export function getCachedPassword(): string | null {
  return cachedPassword;
}
export function setCachedPassword(pwd: string | null | undefined): void {
  cachedPassword = pwd || null;
}
export function clearCachedPassword(): void {
  cachedPassword = null;
}
