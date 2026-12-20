import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunAgentInput } from '@ag-ui/core';
import { lastValueFrom, toArray } from 'rxjs';
import { calculateTool, evaluateCalculator } from '../src/server/calculator.js';
import { clearModelCapabilityCache } from '../src/server/model-capabilities.js';
import { DotAgent } from '../src/server/dot-agent.js';
import { Store } from '../src/server/store.js';
import { WorkspaceStore } from '../src/server/workspace.js';
import { ToolGroupState } from '../src/server/tool-groups.js';
import { completion } from './fixtures/model-stream.js';

interface CalculatorTool {
  parameters: { safeParse: (input: unknown) => { success: boolean } };
  execute: (input: { expression: string }) => Promise<{
    results: Array<{
      name?: string;
      expression: string;
      value: number;
      display: string;
    }>;
  }>;
}

const closers: Array<{ close(): void }> = [];

beforeEach(() => {
  clearModelCapabilityCache();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  clearModelCapabilityCache();
  closers.splice(0).forEach((db) => db.close());
});

describe('evaluateCalculator', () => {
  it('respecte les priorités, parenthèses et plusieurs lignes', () => {
    const result = evaluateCalculator('2 + 3 * 4\n(2 + 3) * 4; 10 - 2 ^ 3');
    expect(result.results.map((line) => line.value)).toEqual([14, 20, 2]);
  });

  it('gère les pourcentages postfixes et les nombres décimaux', () => {
    expect(evaluateCalculator('35%').results[0].value).toBe(0.35);
    expect(evaluateCalculator('4800 * 35%').results[0].value).toBe(1680);
    const sum = evaluateCalculator('0.1 + 0.2').results[0];
    expect(sum.value).toBe(0.3);
    expect(sum.display).toBe('0.3');
  });

  it('nomme les variables et réutilise les termes dans la même requête', () => {
    const result = evaluateCalculator(
      'code_in = 50 * 30\ncode_out = 46 * 30\ncode_in + code_out',
    );
    expect(result.results.map((line) => [line.name, line.value])).toEqual([
      ['code_in', 1500],
      ['code_out', 1380],
      [undefined, 2880],
    ]);
  });

  it('fournit les fonctions mathématiques usuelles', () => {
    const result = evaluateCalculator(
      [
        'round(1 / 3, 2)',
        'ceil(1.2)',
        'floor(1.8)',
        'abs(-4)',
        'min(3, 1, 2)',
        'max(3, 1, 2)',
        'sqrt(16)',
      ].join('\n'),
    );
    expect(result.results.map((line) => line.value)).toEqual([
      0.33, 2, 1, 4, 1, 3, 4,
    ]);
  });

  it('rejette proprement les erreurs et les tentatives de code', () => {
    for (const expression of [
      '',
      '1 +',
      'inconnu + 1',
      '1 / 0',
      '10 ^ 1000',
      'process.exit()',
      "require('fs')",
      'a = 1; a =',
    ]) {
      expect(() => evaluateCalculator(expression), expression).toThrow();
    }
    expect(() =>
      evaluateCalculator(Array.from({ length: 21 }, () => '1+1').join('\n')),
    ).toThrow(/20|lignes/i);
  });
});

describe('outil calculate', () => {
  it('valide le schéma et exécute un calcul nommé', async () => {
    const tool = calculateTool() as unknown as CalculatorTool;
    expect(tool.parameters.safeParse({ expression: '1 + 1' }).success).toBe(
      true,
    );
    expect(tool.parameters.safeParse({ expression: '' }).success).toBe(false);
    expect(
      tool.parameters.safeParse({ expression: 'x'.repeat(4001) }).success,
    ).toBe(false);
    await expect(
      tool.execute({ expression: 'code_in = 50 * 30\ncode_out = 46 * 30' }),
    ).resolves.toEqual({
      results: [
        {
          name: 'code_in',
          expression: 'code_in = 50 * 30',
          value: 1500,
          display: '1500',
        },
        {
          name: 'code_out',
          expression: 'code_out = 46 * 30',
          value: 1380,
          display: '1380',
        },
      ],
    });
    await expect(tool.execute({ expression: '1 / 0' })).rejects.toThrow();
  });
});

describe('enregistrement de calculate dans DotAgent', () => {
  async function toolNames(
    options: {
      toolsEnabled?: boolean;
      capabilityFalse?: boolean;
    } = {},
  ) {
    const store = new Store(':memory:').forUser('owner');
    const workspace = new WorkspaceStore(':memory:', 'owner');
    closers.push(store, workspace);
    workspace.ensureSeed();
    let dot = workspace.dots()[0];
    dot = workspace.updateDot(dot.id, {
      name: dot.name,
      instructions: dot.instructions,
      researchAllowed: dot.researchAllowed,
      memoryAllowed: dot.memoryAllowed,
      toolsEnabled: options.toolsEnabled ?? true,
    });
    if (options.capabilityFalse) {
      workspace.setDotModel(dot.id, 'litellm', 'cap-model');
      dot = workspace.dot(dot.id)!;
    }
    workspace.bindThread('thread-calc-tool', dot.id, 'Calcul');
    const baseUrl = options.capabilityFalse
      ? 'https://litellm.test/v1'
      : 'https://unused.invalid/v1';
    const agent = new DotAgent(
      store,
      workspace,
      {
        apiKey: 'fixture',
        model: options.capabilityFalse ? 'cap-model' : 'custom-model',
        baseUrl,
        runtimeUrl: '',
        voiceName: 'marin',
        slackUsers: [],
        ...(options.capabilityFalse
          ? {
              providers: [
                {
                  id: 'litellm',
                  label: 'LiteLLM',
                  baseUrl,
                  apiKey: 'fixture',
                  models: ['cap-model'],
                },
              ],
            }
          : {}),
      },
      dot.id,
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      new ToolGroupState(),
    );
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith('/model/info')) {
          return Response.json({
            data: [
              {
                model_name: 'cap-model',
                model_info: { supports_function_calling: false },
              },
            ],
          });
        }
        return completion({ role: 'assistant', content: 'ok' });
      });
    const input: RunAgentInput = {
      threadId: 'thread-calc-tool',
      runId: 'run-calc-tool',
      state: {},
      context: [],
      messages: [{ id: 'u1', role: 'user', content: 'Calcule 2+2.' }],
      tools: [],
      forwardedProps: {},
    };
    await lastValueFrom(agent.run(input).pipe(toArray()));
    const modelCall = network.mock.calls.find((call) =>
      String(call[0]).endsWith('/chat/completions'),
    );
    const body = JSON.parse(String(modelCall?.[1]?.body ?? '{}')) as {
      tools?: Array<{ function?: { name?: string } }>;
    };
    return (body.tools ?? []).map((tool) => tool.function?.name ?? '');
  }

  it('expose calculate avec les outils actifs', async () => {
    expect(await toolNames()).toContain('calculate');
  });

  it('ne l’expose pas quand les outils sont coupés ou la capacité false', async () => {
    expect(await toolNames({ toolsEnabled: false })).not.toContain('calculate');
    expect(await toolNames({ capabilityFalse: true })).not.toContain(
      'calculate',
    );
  });
});
