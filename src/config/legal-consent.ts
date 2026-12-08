export type LegalDocument = { version: string; url: string };
export type LegalConfig = { mode: "disabled" } | {
  mode: "optional" | "required"; terms: LegalDocument; privacy: LegalDocument;
};
export const validLegalVersion = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value);

// Only operator-published documents may be acknowledged; never accept a URL from a client.
export function readLegalConfig(env: NodeJS.ProcessEnv = process.env): LegalConfig {
  const mode = env.LEGAL_CONSENT_MODE || "disabled";
  if (mode === "disabled") return { mode };
  if (mode !== "optional" && mode !== "required") throw new Error("Invalid LEGAL_CONSENT_MODE");
  const document = (version: unknown, raw: string | undefined, label: string): LegalDocument => {
    if (!validLegalVersion(version) || !raw || raw.length > 1024 || /\s/.test(raw))
      throw new Error("Invalid legal document configuration: " + label);
    let url: URL;
    try { url = new URL(raw); } catch { throw new Error("Invalid legal document URL: " + label); }
    if (url.protocol !== "https:" || url.username || url.password || url.hash || url.href.length > 1024)
      throw new Error("Legal document requires HTTPS URL without credentials or fragment: " + label);
    return { version, url: url.href };
  };
  return { mode, terms: document(env.LEGAL_TERMS_VERSION, env.LEGAL_TERMS_URL, "terms"),
    privacy: document(env.LEGAL_PRIVACY_VERSION, env.LEGAL_PRIVACY_URL, "privacy") };
}
export function publicLegal(config: LegalConfig) {
  return config.mode === "disabled" ? { mode: config.mode, terms: null, privacy: null }
    : { mode: config.mode, terms: config.terms, privacy: config.privacy };
}
