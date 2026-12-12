import { changeLongPairing, longPairingSummary } from './long-pairing.mjs';

try {
  const action = process.argv[2];
  const state = changeLongPairing(action);
  if (action === 'regenerate') {
    console.log('已重新生成长效配对码，旧长效码和用它建立的连接会失效。');
  }
  console.log(longPairingSummary(state));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
