import assert from 'node:assert/strict';
import test from 'node:test';
import { prioritizeQrEndpoints, qrPairingUrl } from '../desktop/qr-endpoints.mjs';

test('main QR prioritizes public endpoints and keeps their configured order', () => {
  const local = { label: '本地', origin: 'http://192.168.1.2:8787', pairingCode: 'LONG-CODE' };
  const firstPublic = { label: '公网 one', origin: 'https://one.example.com', pairingCode: 'LONG-CODE' };
  const secondPublic = { label: '公网 two', origin: 'https://two.example.com', pairingCode: 'LONG-CODE' };
  assert.deepEqual(prioritizeQrEndpoints([local, firstPublic, secondPublic]), [firstPublic, secondPublic, local]);
  assert.equal(qrPairingUrl(firstPublic), 'https://one.example.com/#pair=LONG-CODE');
});
