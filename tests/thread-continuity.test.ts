import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunAgentInput } from '@ag-ui/core';
import { lastValueFrom, toArray } from 'rxjs';
import { DotAgent } from '../src/server/dot-agent.js';
import { completion } from './fixtures/model-stream.js';
import { Store } from '../src/server/store.js';
import { WorkspaceStore } from '../src/server/workspace.js';
import { SessionBrainStore } from '../src/server/session-brain.js';
import { clearRagCache } from '../src/server/rag.js';

const closers: Array<() => unknown> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0).reverse()) await close();
  clearRagCache();
});

describe('continuité conversationnelle multi-tours', () => {
  it('garde le fil Kimi sur 6 tours : notes récentes, RAG de repli et compaction', async () => {
    const store = new Store(':memory:').forUser('owner');
    const workspace = new WorkspaceStore(':memory:', 'owner');
    workspace.ensureSeed();
    closers.push(
      () => store.close(),
      () => workspace.close(),
    );
    let dot = workspace.dots()[0];
    workspace.updateDot(dot.id, {
      name: dot.name,
      instructions: dot.instructions,
      researchAllowed: dot.researchAllowed,
      memoryAllowed: true,
      skillsEnabled: false,
      documentsEnabled: true,
    });
    dot = workspace.dot(dot.id)!;
    const threadId = 'thread-continuity';
    workspace.bindThread(threadId, dot.id, 'Kimi');

    const root = mkdtempSync(join(tmpdir(), 'continuity-'));
    const brains = new SessionBrainStore({ rootDir: root, promptBytes: 200 });
    closers.push(
      () => rmSync(root, { recursive: true, force: true }),
      () => brains.close(),
    );
    const notes = [
      '# Session notes',
      '',
      '- SUJET-DEPART: Kimi K3 en local',
      ...Array.from(
        { length: 20 },
        (_, index) => `- Détail intermédiaire ${index} ${'x'.repeat(35)}`,
      ),
      '- NOTE-RECENTE: MoE et GGUF',
    ].join('\n');
    await brains.write({ userId: 'owner', dotId: dot.id, threadId }, notes);

    const ragQueries: string[] = [];
    const compressionSystems: string[] = [];
    const mainBodies: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<
        string,
        unknown
      >;
      if (url.endsWith('/rag/search')) {
        const query = String(body.query ?? '');
        ragQueries.push(query);
        if (query.trim() === 'Combien de GPU ?')
          return Response.json({
            covered: false,
            quality: false,
            corpusVersion: 'v-test',
            hits: [],
          });
        return Response.json({
          covered: true,
          quality: true,
          corpusVersion: 'v-test',
          bm25Top: 12,
          hits: [
            {
              title: 'Kimi',
              path: 'kimi',
              snippet:
                'Kimi K3 : cloud, IA locale, Hugging Face, MoE, GGUF et quantisation.',
            },
          ],
        });
      }
      const messages = body.messages as { content?: unknown }[] | undefined;
      const system =
        typeof messages?.[0]?.content === 'string' ? messages[0].content : '';
      if (system.startsWith('You compress')) {
        compressionSystems.push(system);
        return Response.json({
          choices: [
            {
              message: {
                content:
                  'Résumé compaction Kimi cloud IA locale Hugging Face MoE GGUF — décisions et questions ouvertes gardées.',
              },
            },
          ],
        });
      }
      if (system.startsWith('You extract durable notes'))
        return Response.json({
          choices: [{ message: { content: 'NONE' } }],
        });
      mainBodies.push(body);
      return completion({
        role: 'assistant',
        content:
          'Je garde le fil Kimi : cloud, IA locale, Hugging Face, MoE, GGUF.',
      });
    });

    const agent = new DotAgent(
      store,
      workspace,
      {
        apiKey: 'main-key',
        model: 'custom-model',
        baseUrl: 'https://main.invalid/v1',
        runtimeUrl: '',
        voiceName: 'marin',
        slackUsers: [],
        ragUrl: 'https://rag.invalid',
        ragKey: 'test-key',
        contextWindow: 20_000,
      },
      dot.id,
      false,
      undefined,
      undefined,
      brains,
    );
    const big = 'contenu '.repeat(500);
    const messages: RunAgentInput['messages'] = [];
    for (let i = 0; i < 6; i += 1) {
      messages.push({
        id: `u${i}`,
        role: 'user',
        content: `Tour ${i} sur Kimi K3, cloud, IA locale, Hugging Face, MoE et GGUF ${big}`,
      });
      messages.push({
        id: `a${i}`,
        role: 'assistant',
        content: `Réponse ${i} sur Kimi : cloud, IA locale, Hugging Face, MoE, GGUF ${big}`,
      });
    }
    messages.push({ id: 'last', role: 'user', content: 'Combien de GPU ?' });

    await lastValueFrom(
      agent
        .run({
          threadId,
          runId: 'run',
          state: {},
          context: [],
          messages,
          tools: [],
          forwardedProps: {},
        })
        .pipe(toArray()),
    );

    expect(compressionSystems.length).toBeGreaterThan(0);
    const compression = compressionSystems.join('\n');
    expect(compression).toContain('main topic');
    expect(compression).toContain('key entities');
    expect(compression).toContain('relationships between notions');

    expect(ragQueries[0]).toBe('Combien de GPU ?');
    expect(
      ragQueries.some(
        (query) => query.includes('Kimi') && query.includes('MoE'),
      ),
    ).toBe(true);

    const lastMain = mainBodies.at(-1)!;
    const text = JSON.stringify(lastMain.messages ?? []);
    expect(text).toContain('[CONTEXT COMPACTED]');
    expect(text).toContain('SUJET-DEPART');
    expect(text).toContain('NOTE-RECENTE');
    expect(text).toContain('Kimi');
  });
});
