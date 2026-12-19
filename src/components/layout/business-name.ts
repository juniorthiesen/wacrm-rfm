/**
 * Business display name (F28), device-scoped: stored in localStorage,
 * shown in the sidebar instead of the generic product name. No DB /
 * migration — the email brand settings keep their own company_name.
 */
export const BUSINESS_NAME_KEY = "wacrm-business-name";
export const BUSINESS_NAME_EVENT = "wacrm:business-name-changed";

export function readBusinessName(): string {
  try {
    return localStorage.getItem(BUSINESS_NAME_KEY)?.trim() ?? "";
  } catch {
    return "";
  }
}

export function writeBusinessName(name: string) {
  try {
    const trimmed = name.trim();
    if (trimmed) localStorage.setItem(BUSINESS_NAME_KEY, trimmed);
    else localStorage.removeItem(BUSINESS_NAME_KEY);
  } catch {
    // Private browsing: name simply won't persist.
  }
  window.dispatchEvent(new Event(BUSINESS_NAME_EVENT));
}
