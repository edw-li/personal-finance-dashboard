// The SnapTrade round trip (2026-12-17 account connections spec §11.3): its portal is a full-page
// redirect, so the page that comes back is a fresh load that remembers nothing. One session flag says
// "we went to SnapTrade"; Settings takes it on arrival, shows the card, and the card asks the server
// what arrived. The flag holds no token and no address, only where the reader went.

export const RETURNING_KEY = 'connections:returning'

/** Set just before the page leaves for SnapTrade's portal. */
export function markReturning(): void {
  sessionStorage.setItem(RETURNING_KEY, 'snaptrade')
}

/** True once per return: the flag is cleared as it is read, so a reload does not ask again. */
export function takeReturning(): boolean {
  const value = sessionStorage.getItem(RETURNING_KEY)
  if (value === null) return false
  sessionStorage.removeItem(RETURNING_KEY)
  return value === 'snaptrade'
}

/** Where SnapTrade sends the reader back to: this server's own Settings page. */
export function snaptradeReturnUrl(): string {
  return `${window.location.origin}/settings`
}
