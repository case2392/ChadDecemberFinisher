// Turning a client address into the key that rate limits are counted against.

function expandIpv6(address) {
  const [head, tail] = address.split('::');
  const headGroups = head ? head.split(':') : [];
  const tailGroups = tail ? tail.split(':') : [];
  const missing = tail === undefined ? 0 : 8 - headGroups.length - tailGroups.length;
  return [...headGroups, ...Array(Math.max(missing, 0)).fill('0'), ...tailGroups];
}

/**
 * IPv4 addresses are used as they are. An IPv6 address is cut down to its /64 network,
 * because one household or phone is normally handed a whole /64 and could otherwise
 * dodge a limit by hopping between its addresses.
 */
export function rateLimitKey(address) {
  const ip = (address ?? '').trim().toLowerCase();
  if (!ip) return 'local';
  if (!ip.includes(':') || ip.includes('.')) return ip;
  const network = expandIpv6(ip).slice(0, 4).map((group) => group.replace(/^0+(?=.)/, ''));
  return `${network.join(':')}::/64`;
}
