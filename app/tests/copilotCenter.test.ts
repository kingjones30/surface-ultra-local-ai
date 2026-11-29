import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { decorateProviders, mergeMcpConfig, parseProviderListJson } from '../electron/features/copilot-center/logic';
import { applyMcpMerge } from '../electron/features/copilot-center/mcpFile';

const sample = JSON.stringify([
  {
    id: 'p1',
    name: 'Local',
    baseUrl: 'http://127.0.0.1:9930/v1/',
    models: [{ modelId: 'my-model', displayName: 'Mine', vision: 1 }],
  },
  {
    id: 'p2',
    name: 'Elsewhere',
    baseUrl: 'http://localhost:9930/v1',
    models: [{ modelId: 'not-ours', displayName: '', vision: false }],
  },
  { id: 'skip' },
], null, 2);

describe('provider list parsing', () => {
  it('keeps custom providers and marks the router and downloaded recipes', () => {
    const parsed = parseProviderListJson(sample);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.providers).toHaveLength(2);
    expect(parsed.providers[1].models[0].displayName).toBe('not-ours');
    const decorated = decorateProviders(parsed.providers, 'http://127.0.0.1:9930/v1', new Set(['my-model']), new Set(['my-model', 'other']));
    expect(decorated[0].pointsAtRouter).toBe(true);
    expect(decorated[0].recipeDownloaded).toBe(true);
    expect(decorated[0].knownRecipe).toBe(true);
    expect(decorated[0].models[0].vision).toBe(true);
    expect(decorated[1].pointsAtRouter).toBe(false);
    expect(decorated[1].knownRecipe).toBe(false);
    expect(decorated[1].recipeDownloaded).toBe(false);
    const waiting = decorateProviders(parsed.providers, 'http://127.0.0.1:9930/v1', new Set(), new Set(['my-model']));
    expect(waiting[0].knownRecipe).toBe(true);
    expect(waiting[0].recipeDownloaded).toBe(false);
  });

  it('rejects a list that is not JSON', () => {
    expect(parseProviderListJson('{').ok).toBe(false);
    expect(parseProviderListJson('{}').ok).toBe(false);
    expect(parseProviderListJson('').ok).toBe(true);
  });
});

describe('mcp-config merge', () => {
  it('keeps the user entries, is idempotent, and backs up only when the file changes', () => {
    const existing = `${JSON.stringify({
      note: 'keep me',
      mcpServers: {
        mine: { command: 'mine' },
        markitdown: { command: 'custom-command' },
      },
    }, null, 2)}\n`;
    const recommended = {
      markitdown: { command: 'markitdown-mcp', tools: ['*'] },
      context7: { type: 'stdio', command: 'npx' },
    };
    const first = mergeMcpConfig(existing, recommended);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.changed).toBe(true);
    expect(first.added).toEqual(['context7']);
    expect(first.keptUser).toEqual(['markitdown', 'mine']);
    const parsed = JSON.parse(first.next) as { note: string; mcpServers: Record<string, { command: string }> };
    expect(parsed.note).toBe('keep me');
    expect(parsed.mcpServers.mine.command).toBe('mine');
    expect(parsed.mcpServers.markitdown.command).toBe('custom-command');
    expect(parsed.mcpServers.context7.command).toBe('npx');
    const second = mergeMcpConfig(first.next, recommended);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.changed).toBe(false);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-lane-'));
    const file = path.join(dir, 'mcp-config.json');
    try {
      fs.writeFileSync(file, existing);
      const wrote = applyMcpMerge(file, recommended);
      expect(wrote.ok).toBe(true);
      if (!wrote.ok) return;
      expect(wrote.changed).toBe(true);
      expect(wrote.backup && fs.existsSync(wrote.backup)).toBe(true);
      expect(fs.readFileSync(wrote.backup ?? '', 'utf8')).toBe(existing);
      const again = applyMcpMerge(file, recommended);
      expect(again.ok).toBe(true);
      if (!again.ok) return;
      expect(again.changed).toBe(false);
      expect(again.backup).toBeNull();
      expect(fs.readdirSync(dir).filter((name) => name.includes('.backup-'))).toHaveLength(1);
      const broken = path.join(dir, 'broken.json');
      fs.writeFileSync(broken, '{');
      expect(applyMcpMerge(broken, recommended).ok).toBe(false);
      expect(fs.readFileSync(broken, 'utf8')).toBe('{');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses to write when mcpServers is not an object', () => {
    const result = mergeMcpConfig('{"mcpServers":[]}', { context7: { command: 'npx' } });
    expect(result.ok).toBe(false);
  });
});
