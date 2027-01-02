export const BUILTIN_RELAY_ORIGINS = Object.freeze([
  'https://morai.huivos.com',
  'https://morai2.huivos.com'
]);

const legacyRelayOrigins = new Map([
  ['https://morai-a.huivos.com', BUILTIN_RELAY_ORIGINS[0]],
  ['https://morai-b.huivos.com', BUILTIN_RELAY_ORIGINS[1]]
]);

export function canonicalRelayOrigin(origin) {
  return legacyRelayOrigins.get(origin) || origin;
}

export function uniqueRelayOrigins(origins) {
  return [...new Set(origins.map(canonicalRelayOrigin))];
}
