export function polarDestination(raw: string): string {
  const url = new URL(raw);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !["polar.sh", "sandbox.polar.sh", "checkout.polar.sh", "checkout.sandbox.polar.sh"].includes(url.hostname)
  ) {
    throw new Error("Invalid payment destination");
  }
  return url.href;
}
