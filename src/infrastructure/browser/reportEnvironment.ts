type ClientHints = { brands?: { brand: string; version: string }[] };

export function reportEnvironment() {
  const brands = (navigator as Navigator & { userAgentData?: ClientHints }).userAgentData?.brands;
  const chrome = brands?.find(({ brand }) => brand === "Google Chrome") ?? brands?.find(({ brand }) => brand === "Chromium");
  const chromeMajor = Number.parseInt(chrome?.version ?? "", 10);
  return chrome && Number.isFinite(chromeMajor) ? { userAgentBrand: chrome.brand, chromeMajor } : {};
}
