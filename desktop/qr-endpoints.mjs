export function prioritizeQrEndpoints(endpoints) {
  return endpoints.map((endpoint, index) => ({ endpoint, index })).sort((a, b) =>
    Number(b.endpoint.label.startsWith('公网 ')) - Number(a.endpoint.label.startsWith('公网 ')) || a.index - b.index
  ).map(({ endpoint }) => endpoint);
}

export function qrPairingUrl(endpoint) {
  if (endpoint.pairingUrl) return endpoint.pairingUrl;
  return endpoint.origin + '/#pair=' + encodeURIComponent(endpoint.pairingCode);
}
