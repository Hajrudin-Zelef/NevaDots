import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunAgentInput } from '@ag-ui/core';
import { lastValueFrom, toArray } from 'rxjs';
import { createCorpusTool } from '../src/server/corpus-tool.js';
import { clearRagCache } from '../src/server/rag.js';
import { clearModelCapabilityCache } from '../src/server/model-capabilities.js';
import { DotAgent } from '../src/server/dot-agent.js';
import { Store } from '../src/server/store.js';
import { WorkspaceStore } from '../src/server/workspace.js';
import { ToolGroupState } from '../src/server/tool-groups.js';
import { completion } from './fixtures/model-stream.js';

interface CorpusTool {
  parameters: {
    safeParse: (input: unknown) => { success: boolean };
  };
  execute: (input: { query: string }) => Promise<{
    status: 'ok' | 'no_facts' | 'limit';
    facts: string[];
  }>;
}

const config = {
  ragUrl: 'https://rag.test',
  ragKey: 'ws_test',
  ragTimeoutMs: 1000,
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeTool(options: { max?: number } = {}) {
  const budget = { used: 0, max: options.max ?? 2 };
  const onFacts = vi.fn();
  const tool = createCorpusTool({
    config,
    budget,
    onFacts,
  }) as unknown as CorpusTool;
  return { tool, budget, onFacts };
}

const closers: Array<{ close(): void }> = [];

beforeEach(() => {
  clearRagCache();
  clearModelCapabilityCache();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  clearRagCache();
  clearModelCapabilityCache();
  closers.splice(0).forEach((db) => db.close());
});

describe('outil search_corpus', () => {
  it('valide strictement la requête (3 à 300 caractères)', () => {
    const { tool } = makeTool();
    expect(tool.parameters.safeParse({ query: '' }).success).toBe(false);
    expect(tool.parameters.safeParse({ query: 'ab' }).success).toBe(false);
    expect(tool.parameters.safeParse({ query: 'x'.repeat(301) }).success).toBe(
      false,
    );
    expect(
      tool.parameters.safeParse({ query: 'DeepSeek V4.1 prix API' }).success,
    ).toBe(true);
  });

  it('renvoie les faits sans titre, chemin ni URL et signale les extraits', async () => {
    const hits = [
      {
        title: 'Titre interne secret',
        path: 'secret/path.md',
        snippet: 'DeepSeek V4.1 Flash coûte 0,28 $.',
        dates: '2026-12-18',
      },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          covered: true,
          quality: true,
          corpusVersion: 'v-secret',
          hits,
        }),
      ),
    );
    const { tool, budget, onFacts } = makeTool();
    const result = await tool.execute({ query: 'DeepSeek V4.1 prix API' });
    expect(result.status).toBe('ok');
    expect(result.facts).toHaveLength(1);
    expect(result.facts.join('\n')).toContain(
      'DeepSeek V4.1 Flash coûte 0,28 $.',
    );
    expect(result.facts[0]).toBe(
      '- (2026-12-18) DeepSeek V4.1 Flash coûte 0,28 $.',
    );
    expect(JSON.stringify(result)).not.toContain('Titre interne secret');
    expect(JSON.stringify(result)).not.toContain('secret/path.md');
    expect(JSON.stringify(result)).not.toContain('https://');
    expect(onFacts).toHaveBeenCalledWith(hits);
    expect(budget.used).toBe(1);
  });

  it('renvoie no_facts sur bruit BM25, non couvert ou erreur réseau', async () => {
    for (const handler of [
      async () =>
        jsonResponse({
          covered: true,
          quality: false,
          hits: [{ title: 'Bruit', path: 'p', snippet: 'Hors sujet.' }],
        }),
      async () =>
        jsonResponse({ covered: false, corpusVersion: 'v1', hits: [] }),
      async () => {
        throw new Error('ECONNREFUSED');
      },
    ]) {
      clearRagCache();
      vi.stubGlobal('fetch', vi.fn(handler));
      const { tool, onFacts } = makeTool();
      await expect(
        tool.execute({ query: 'Question sans réponse' }),
      ).resolves.toEqual({ status: 'no_facts', facts: [] });
      expect(onFacts).not.toHaveBeenCalled();
    }
  });

  it('demande 6 extraits et conserve jusqu’à 5 faits, 4e et 5e inclus', async () => {
    const hits = Array.from({ length: 6 }, (_, index) => ({
      title: `Titre ${index + 1}`,
      path: `p/${index + 1}.md`,
      snippet: `Fait numéro ${index + 1}.`,
      dates: `2026-12-0${index + 1}`,
    }));
    let sentLimit: number | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        sentLimit = (
          JSON.parse(String(init?.body ?? '{}')) as { limit?: number }
        ).limit;
        return jsonResponse({
          covered: true,
          quality: true,
          corpusVersion: 'v1',
          hits,
        });
      }),
    );
    const { tool } = makeTool();
    const result = await tool.execute({
      query: 'Question avec plusieurs faits utiles',
    });
    expect(sentLimit).toBe(6);
    expect(result.status).toBe('ok');
    expect(result.facts).toHaveLength(5);
    expect(result.facts[3]).toContain('Fait numéro 4.');
    expect(result.facts[4]).toContain('Fait numéro 5.');
  });

  it('plafonne à 2 appels par tour sans appel réseau au troisième', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        covered: true,
        quality: true,
        corpusVersion: 'v1',
        hits: [{ title: 'T', path: 'p', snippet: 'Un fait.' }],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { tool } = makeTool({ max: 2 });
    expect((await tool.execute({ query: 'Première requête' })).status).toBe(
      'ok',
    );
    expect((await tool.execute({ query: 'Deuxième requête' })).status).toBe(
      'ok',
    );
    expect((await tool.execute({ query: 'Troisième requête' })).status).toBe(
      'limit',
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('enregistrement search_corpus dans DotAgent', () => {
  async function toolNames(
    options: {
      documentsEnabled?: boolean;
      toolsEnabled?: boolean;
      ragUrl?: boolean;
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
      documentsEnabled: options.documentsEnabled ?? true,
      toolsEnabled: options.toolsEnabled ?? true,
    });
    if (options.capabilityFalse) {
      workspace.setDotModel(dot.id, 'litellm', 'cap-model');
      dot = workspace.dot(dot.id)!;
    }
    workspace.bindThread('thread-corpus-tool', dot.id, 'Corpus');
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
        ...(options.ragUrl === false
          ? {}
          : { ragUrl: 'https://rag.test', ragKey: 'ws_test' }),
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
          return jsonResponse({
            data: [
              {
                model_name: 'cap-model',
                model_info: { supports_function_calling: false },
              },
            ],
          });
        }
        if (url.endsWith('/rag/search')) {
          return jsonResponse({
            covered: false,
            corpusVersion: 'v1',
            hits: [],
          });
        }
        return completion({ role: 'assistant', content: 'ok' });
      });
    const input: RunAgentInput = {
      threadId: 'thread-corpus-tool',
      runId: 'run-corpus-tool',
      state: {},
      context: [],
      messages: [{ id: 'u1', role: 'user', content: 'Bonjour.' }],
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

  it('expose search_corpus quand corpus et outils sont actifs', async () => {
    const names = await toolNames();
    expect(names).toContain('search_corpus');
    expect(names).toContain('load_tools');
  });

  it('ne l’expose pas quand les outils sont coupés', async () => {
    const names = await toolNames({ toolsEnabled: false });
    expect(names).not.toContain('search_corpus');
  });

  it('ne l’expose pas quand la capacité modèle est false', async () => {
    const names = await toolNames({ capabilityFalse: true });
    expect(names).not.toContain('search_corpus');
  });

  it('ne l’expose pas sans documentsEnabled ni sans RAG_URL', async () => {
    expect(await toolNames({ documentsEnabled: false })).not.toContain(
      'search_corpus',
    );
    expect(await toolNames({ ragUrl: false })).not.toContain('search_corpus');
  });
});
