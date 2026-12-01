import { EARLY_ACCESS_ENABLED } from "./early-access";
import { LAUNCH_OWNER } from "./verification-policy";

export const STUDIO_ACCESS_ERROR = "Studio access is currently reserved for the owner wallet. Public access is not available yet.";

// Called only with the owner from a verified, unexpired server session.
// A submitted application, URL, or browser storage value never grants access.
export function hasStudioAccess(owner: string | null | undefined): boolean {
  return !!owner && /^0x[0-9a-fA-F]{40}$/.test(owner) &&
    (!EARLY_ACCESS_ENABLED || owner.toLowerCase() === LAUNCH_OWNER.toLowerCase());
}
