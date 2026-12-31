import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildCopilotArgs,
  buildMcpConfig,
  buildProvidersConfig,
  formatCopilotCommand,
  MCP_CONFIG_FILENAME,
  PROVIDERS_CONFIG_FILENAME,
  quoteArg,
} from '../src/copilot/command.js';
import { countToolCalls, localProviderForRecipe, prepareCopilotRun, runCopilot, summarizeCopilotOutput } from '../src/copilot/driver.js';
import { availableToolsArgument, DENY_TOOL_ARGUMENT } from '../src/copilot/tools.js';
import { setRollbackFloor } from '../src/journal.js';
import { rollbackFloorFrom } from '../src/server.js';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'super-ultra-copilot-'));
  dirs.push(dir);
  return dir;
}

describe('buildCopilotArgs', () => {
  it('uses the documented flag order and the MCP tool allowlist', () => {
    const prompt = 'fix the failing gate\nthen stop';
    const args = buildCopilotArgs({ cwd: 'agent-dir', model: 'any-model', prompt });
    expect(args).toEqual([
      '-C', 'agent-dir',
      '--model', 'any-model',
      '--additional-mcp-config', `@${MCP_CONFIG_FILENAME}`,
      '--disable-builtin-mcps',
      '--available-tools', availableToolsArgument(),
      '--allow-tool', 'super-ultra-builder',
      '--deny-tool', DENY_TOOL_ARGUMENT,
      '--no-ask-user',
      '--no-custom-instructions',
      '--no-auto-update',
      '--output-format', 'json',
      '-p', prompt,
    ]);
    expect(availableToolsArgument().split(',')).toEqual([
      'mcp:super-ultra-builder-check_pc',
      'mcp:super-ultra-builder-list_recipes',
      'mcp:super-ultra-builder-download_recipe',
      'mcp:super-ultra-builder-start_router',
      'mcp:super-ultra-builder-stop_router',
      'mcp:super-ultra-builder-load_model',
      'mcp:super-ultra-builder-get_preset',
      'mcp:super-ultra-builder-set_preset_value',
      'mcp:super-ultra-builder-run_gates',
      'mcp:super-ultra-builder-register_copilot',
      'mcp:super-ultra-builder-read_log',
      'mcp:super-ultra-builder-rollback',
      'mcp:super-ultra-builder-check_recipe_files',
      'mcp:super-ultra-builder-use_recipe_file',
    ]);
    expect(DENY_TOOL_ARGUMENT).toBe('shell,write,read,url,memory');
    const line = formatCopilotCommand(args);
    expect(line.startsWith('copilot -C agent-dir --model any-model --additional-mcp-config @mcp-config.json ')).toBe(true);
    expect(line).toContain('"fix the failing gate');
  });

  it('quotes each argument so a real Windows process reads back exactly the same text', () => {
    expect(quoteArg('plain')).toBe('plain');
    expect(quoteArg('')).toBe('""');
    expect(quoteArg('C:\\a b\\')).toBe('"C:\\a b\\\\"');
    expect(quoteArg('say "hi"')).toBe('"say \\"hi\\""');
    expect(quoteArg('a\\"b c')).toBe('"a\\\\\\"b c"');
    const samples = ['C:\\a b\\', 'say "hi"', 'a\\"b c', 'two\\\\ "q" \\\\', 'line one\nline two', 'tab\there', 'x'];
    const script = 'process.stdout.write(JSON.stringify(process.argv.slice(1)))';
    // Verbatim: the command line is exactly these quoted strings, including the program path (which has a space).
    const result = spawnSync(process.execPath, ['-e', quoteArg(script), '--', ...samples.map(quoteArg)], {
      argv0: quoteArg(process.execPath),
      encoding: 'utf8',
      windowsVerbatimArguments: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(samples);
  });
});

describe('MCP and provider config', () => {
  it('writes a local MCP server with every tool and deferTools never', () => {
    const config = buildMcpConfig('builder/dist/server.js', 'repo-root');
    expect(config).toEqual({
      mcpServers: {
        'super-ultra-builder': {
          type: 'local',
          command: 'node',
          args: ['builder/dist/server.js'],
          cwd: 'repo-root',
          tools: ['*'],
          deferTools: 'never',
        },
      },
    });
  });

  it('builds an OpenAI provider for the same recipe with no API key', () => {
    const config = buildProvidersConfig({
      recipeId: 'gemma-4-26b-a4b-fast',
      displayName: 'Gemma 4 26B fast',
      baseUrl: 'http://127.0.0.1:9930/v1',
      maxPromptTokens: 253952,
      vision: true,
    });
    expect(config.providers).toEqual([
      { name: 'surface-ultra-router', type: 'openai', baseUrl: 'http://127.0.0.1:9930/v1' },
    ]);
    expect(config.models[0]).toMatchObject({
      id: 'gemma-4-26b-a4b-fast',
      maxPromptTokens: 253952,
      maxOutputTokens: 8192,
      capabilities: { supports: { vision: true, toolCalls: true } },
    });
    expect(JSON.stringify(config)).not.toContain('apiKey');
    const fromRouter = localProviderForRecipe({
      recipeId: 'gemma-4-26b-a4b-fast',
      displayName: 'Gemma 4 26B fast',
      routerBase: 'http://127.0.0.1:9930/',
      maxPromptTokens: 253952,
      vision: true,
    });
    expect(fromRouter.providers[0]?.baseUrl).toBe('http://127.0.0.1:9930/v1');
  });
});

describe('model name and rollback floor', () => {
  it("names a model of the run's own provider with that provider, and a hosted model plainly", () => {
    const localProvider = localProviderForRecipe({
      recipeId: 'gemma-4-26b-a4b-fast', displayName: 'Gemma', routerBase: 'http://127.0.0.1:9930', maxPromptTokens: 1000, vision: true,
    });
    const model = (name: string, provider?: typeof localProvider) => {
      const args = buildCopilotArgs({ cwd: 'dir', model: name, prompt: 'p', localProvider: provider });
      return args[args.indexOf('--model') + 1];
    };
    expect(model('gemma-4-26b-a4b-fast', localProvider)).toBe('surface-ultra-router/gemma-4-26b-a4b-fast');
    expect(model('hosted-model', localProvider)).toBe('hosted-model');
    expect(model('hosted-model')).toBe('hosted-model');
  });

  it("hands the build's rollback floor to the separate tool server", () => {
    const cwd = tempDir();
    const serverArgs = () => {
      prepareCopilotRun({ cwd, model: 'm', prompt: 'p', serverJs: 'server.js', repoRoot: 'root', timeoutMs: 1 });
      return JSON.parse(fs.readFileSync(path.join(cwd, MCP_CONFIG_FILENAME), 'utf8')).mcpServers['super-ultra-builder'].args;
    };
    try {
      expect(serverArgs()).toEqual(['server.js']);
      setRollbackFloor(7);
      expect(serverArgs()).toEqual(['server.js', '--rollback-floor', '7']);
      expect(rollbackFloorFrom(serverArgs().slice(1))).toBe(7);
    } finally {
      setRollbackFloor(0);
    }
    expect(rollbackFloorFrom([])).toBe(0);
    for (const bad of [['--rollback-floor'], ['--rollback-floor', '-1'], ['--rollback-floor', 'x']]) {
      expect(() => rollbackFloorFrom(bad)).toThrow('journal entry number');
    }
  });
});

describe('prepareCopilotRun', () => {
  it('writes the MCP config and does not spawn when no time remains', async () => {
    const cwd = tempDir();
    const prepared = prepareCopilotRun({
      cwd,
      model: 'any-model',
      prompt: 'prompt',
      serverJs: 'builder/dist/server.js',
      repoRoot: 'repo-root',
      timeoutMs: 1,
    });
    const mcp = JSON.parse(fs.readFileSync(path.join(cwd, MCP_CONFIG_FILENAME), 'utf8'));
    expect(mcp.mcpServers['super-ultra-builder'].command).toBe('node');
    expect(prepared.args[0]).toBe('-C');
    expect(prepared.args[1]).toBe(cwd);
    expect(fs.existsSync(path.join(cwd, PROVIDERS_CONFIG_FILENAME))).toBe(false);

    const skipped = await runCopilot({
      cwd,
      model: 'any-model',
      prompt: 'prompt',
      serverJs: 'builder/dist/server.js',
      repoRoot: 'repo-root',
      timeoutMs: 0,
      command: 'copilot-must-not-start',
    });
    expect(skipped.timedOut).toBe(true);
    expect(skipped.summary).toBe('No time left in the build budget');
    expect(skipped.toolCalls).toBe(0);
    expect(skipped.exitCode).toBeNull();
  });

  it('writes providers.json and sets COPILOT_PROVIDERS_CONFIG for a local agent', () => {
    const cwd = tempDir();
    const localProvider = localProviderForRecipe({
      recipeId: 'gemma-4-26b-a4b-fast',
      displayName: 'Gemma 4 26B fast',
      routerBase: 'http://127.0.0.1:9930',
      maxPromptTokens: 253952,
      vision: true,
    });
    const prepared = prepareCopilotRun({
      cwd,
      model: 'gemma-4-26b-a4b-fast',
      prompt: 'prompt',
      serverJs: 'builder/dist/server.js',
      repoRoot: 'repo-root',
      timeoutMs: 1,
      localProvider,
    });
    expect(prepared.env.COPILOT_PROVIDERS_CONFIG).toBe(path.join(cwd, PROVIDERS_CONFIG_FILENAME));
    expect(prepared.commandLine.startsWith(`COPILOT_PROVIDERS_CONFIG=${path.join(cwd, PROVIDERS_CONFIG_FILENAME)} `)).toBe(true);
    const written = JSON.parse(fs.readFileSync(path.join(cwd, PROVIDERS_CONFIG_FILENAME), 'utf8'));
    expect(written.models[0].id).toBe('gemma-4-26b-a4b-fast');
    expect(prepared.args[prepared.args.indexOf('--model') + 1]).toBe('surface-ultra-router/gemma-4-26b-a4b-fast');
  });
});

describe('JSONL output', () => {
  it('counts tool.execution_start records and keeps the last assistant message', () => {
    const stdout = [
      '{"type":"session.start"}',
      'not json',
      '{"type":"tool.execution_start","data":{"toolName":"super-ultra-builder-set_preset_value"}}',
      '{"event":{"type":"tool.execution_start"}}',
      '{"type":"assistant.message","data":{"content":"first note"}}',
      '{"type":"assistant.message","data":{"content":"changed ctx-size"}}',
    ].join('\n');
    expect(countToolCalls(stdout)).toBe(2);
    expect(summarizeCopilotOutput(stdout, '', false)).toBe('changed ctx-size');
    expect(summarizeCopilotOutput('', 'router down', true, 'spawn failed')).toBe('spawn failed');
    expect(summarizeCopilotOutput('', '', true)).toBe('Copilot timed out before it exited');
  });

  it("shows Copilot's own session error when it never answered", () => {
    // Copilot CLI 1.0.125 on the Surface (2026-12-11), asked for a router model it would not use.
    const stdout = [
      JSON.stringify({ type: 'session.start', data: { selectedModel: 'minicpm-v-4.7-thinking' } }),
      JSON.stringify({ type: 'session.error', data: { errorType: 'query', message: 'Execution failed: Model "minicpm-v-4.7-thinking" is not available.' } }),
      JSON.stringify({ type: 'session.shutdown', data: {} }),
    ].join('\n');
    expect(summarizeCopilotOutput(stdout, '', false)).toBe('Copilot: Execution failed: Model "minicpm-v-4.7-thinking" is not available.');
    // An answer still wins over an error from earlier in the session.
    const answered = `${stdout}\n${JSON.stringify({ type: 'assistant.message', data: { content: 'Set ctx-size 65536.' } })}`;
    expect(summarizeCopilotOutput(answered, '', false)).toBe('Set ctx-size 65536.');
  });
});
