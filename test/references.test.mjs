import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { iconFiles, pluginIconFiles, readReferenceIcon } from '../lib/reference-icons.mjs';
import { enabledReferences, publicReference, referenceEntries, referenceIds, resolveReferences } from '../lib/references.mjs';
import { transcript } from '../lib/transcript.mjs';

test('the reference catalog validates selections against the current Codex configuration', () => {
  const pdf = { id: 'pdf@local', name: 'pdf', installed: true, enabled: true, interface: { displayName: 'PDF' } };
  const path = 'D:\\workspace\\skills\\pdf\\SKILL.md';
  const entries = referenceEntries({ marketplaces: [{ name: 'local', plugins: [pdf,
    { ...pdf, id: 'missing@local', installed: false },
    { ...pdf, id: 'inaccessible@local', availability: 'DISABLED_BY_ADMIN' }
  ] }] }, { data: [{ skills: [
    { enabled: true, path, name: 'pdf:read', scope: 'user', pluginId: pdf.id },
    { enabled: false, path: 'D:\\disabled\\SKILL.md', name: 'disabled' }
  ] }] });
  assert.equal(entries.length, 2);
  const visible = entries.map(publicReference);
  assert.ok(visible.every(item => !('path' in item)));
  const ids = referenceIds(visible.map(item => item.id));
  assert.deepEqual(resolveReferences(ids, entries), [
    { type: 'mention', name: 'PDF', path: 'plugin://pdf@local' },
    { type: 'skill', name: 'pdf:read', path }
  ]);
  assert.deepEqual(enabledReferences(entries, { pendingDisabledPluginIds: [pdf.id] }), []);
  assert.throws(() => resolveReferences(ids, []), /已不可用/);
  assert.throws(() => referenceIds([path]), /引用无效/);
  assert.throws(() => referenceIds([ids[0], ids[0]]), /引用无效/);
  const state = { turns: [{ id: 'turn', items: [{ id: 'item', type: 'userMessage', content: resolveReferences(ids, entries) }] }] };
  assert.deepEqual(transcript(state).items[0].references.map(item => item.iconId), ids);
});

test('transcript exposes native reference labels without leaking local paths', () => {
  const refs = [
    { type: 'mention', name: 'PDF', path: 'plugin://pdf@local' },
    { type: 'skill', name: 'pdf:read', path: 'D:\\workspace\\skills\\pdf\\SKILL.md' }
  ];
  const state = { turns: [{ id: 'turn', items: [{ id: 'item', type: 'userMessage', content: refs }] }] };
  const output = transcript(state).items[0].references;
  assert.deepEqual(output.map(({ kind, label }) => ({ kind, label })), [{ kind: 'plugin', label: 'PDF' }, { kind: 'skill', label: 'pdf:read' }]);
  assert.ok(output.every(item => !('path' in item)));
});

test('reference artwork resolves installed manifests and rejects files outside the asset folder', async t => {
  const home = await mkdtemp(join(tmpdir(), 'morai-reference-icons-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const plugin = { name: 'demo', version: '1.2.3', source: { type: 'remote' } };
  const source = pluginIconFiles(plugin, 'registry', home);
  const cachedVersion = join(source.root, '1.2.2');
  const manifest = join(cachedVersion, '.codex-plugin', 'plugin.json');
  await mkdir(dirname(manifest), { recursive: true });
  await writeFile(manifest, JSON.stringify({ interface: { composerIcon: './logo.svg' } }));
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="6"/></svg>';
  await writeFile(join(cachedVersion, 'logo.svg'), svg);
  await writeFile(join(cachedVersion, 'bad.png'), svg);
  const outside = join(home, 'outside.svg');
  await writeFile(outside, svg);
  assert.equal(await readReferenceIcon([iconFiles(cachedVersion, outside, 'bad.png')]), null);
  const icon = await readReferenceIcon([iconFiles(cachedVersion, 'missing.png'), source]);
  assert.equal(icon.type, 'image/svg+xml');
  assert.equal(icon.bytes.toString(), svg);
  assert.equal(pluginIconFiles({ ...plugin, name: '..' }, 'registry', home), undefined);
});
