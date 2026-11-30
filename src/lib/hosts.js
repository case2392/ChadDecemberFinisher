// Keeps everyone on one address. The site answers on both the bare domain and www, but a
// sign-in cookie belongs to exactly one host, so a person who joined on one and returned
// on the other would look signed out.

/** For a `www.` address, the same URL on the bare domain; otherwise null. */
export function bareDomainRedirect(url) {
  if (!url.hostname.startsWith('www.')) return null;
  const target = new URL(url);
  target.hostname = url.hostname.slice('www.'.length);
  return target.toString();
}
