import test from 'node:test';
import assert from 'node:assert/strict';
import { detectCli } from '../lib/providers/cli/platform.mjs';
import { checkLocalConversation } from '../lib/software/local-model.mjs';

// Opt in with paths to official binaries. Isolated homes, synthetic credentials,
// no desktop profile and only a loopback model. This exercises the real wire format.
const binaries = {
  'codex-cli': process.env.MORAI_TEST_CODEX_EXE,
  'claude-code': process.env.MORAI_TEST_CLAUDE_EXE,
  'deepseek-harness': process.env.MORAI_TEST_DSH_EXE,
  opencode: process.env.MORAI_TEST_OPENCODE_EXE
};

for (const [id, path] of Object.entries(binaries)) test('正式 CLI 与本机模拟模型 · ' + id, {
  skip: !path, timeout: 100000
}, async t => {
  const spec = detectCli(id, { env: { MORAI_CODEX_CLI: path, MORAI_CLAUDE_CLI: path, MORAI_OPENCODE_CLI: path, MORAI_DEEPSEEK_CLI: path } });
  const steps = [];
  const result = await checkLocalConversation(id, spec, t.signal, (key, state) => {
    if (state === 'pass') steps.push(key);
  });
  assert.match(result.first, /FIRST_OK/);
  assert.match(result.second, /SECOND_OK/);
  assert.equal(result.context, true);
  assert.deepEqual(steps, ['first', 'resume', 'context']);
});
