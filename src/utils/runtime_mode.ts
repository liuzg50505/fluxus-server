export function isDevMode(): boolean {
  return process.env.FLUXUS_MODE?.toLowerCase() === "dev";
}
