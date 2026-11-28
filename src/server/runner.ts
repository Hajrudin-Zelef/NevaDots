import { Store } from './store.js';
import type { Result, Memory } from '../shared/types.js';
import type { Claim } from './store.js';
import { research, type Config } from './research.js';
/** Hard wall-clock ceiling for one background run (env RESEARCH_TIMEOUT_MS). */
const DEFAULT_RUN_TIMEOUT_MS = 10 * 60_000;
function formatTimeout(ms: number): string {
  if (ms >= 60_000) return `${Math.round(ms / 60_000)} min`;
  if (ms >= 1000) return `${Math.round(ms / 1000)} s`;
  return `${ms} ms`;
}
export class Runner {
  private timer?: ReturnType<typeof setInterval>;
  /** Runs actifs : contrôleur + propriétaire (un compte ne tue que les siens). */
  private active = new Map<
    string,
    { controller: AbortController; userId: string }
  >();
  constructor(
    private store: Store,
    private config: Config,
    private execute?: (
      claim: Claim,
      memories: Memory[],
      signal: AbortSignal,
      progress: (text: string) => void,
    ) => Promise<Result>,
  ) {}
  start() {
    if (!this.timer) {
      this.timer = setInterval(() => void this.tick(), 1000);
      void this.tick();
    }
  }
  stop() {
    clearInterval(this.timer);
    this.timer = undefined;
    for (const task of this.store.tasksAll()) {
      if (this.active.has(task.id) && task.lease)
        this.store
          .forUser(task.userId)
          .interrupt(
            { ...task, lease: task.lease },
            'Server stopped during this run. Review completed effects before retrying.',
          );
    }
    this.abortAll();
  }
  abort(id: string, userId?: string) {
    const entry = this.active.get(id);
    if (!entry) return;
    // Garde inter-comptes : un compte ne peut arrêter que ses propres runs
    // (les ids sont aléatoires, mais on ne s'en contente pas).
    if (userId !== undefined && entry.userId !== userId) return;
    entry.controller.abort(new Error('Run stopped.'));
  }
  abortAll() {
    for (const entry of this.active.values())
      entry.controller.abort(
        new Error('Run stopped because settings changed.'),
      );
  }
  /** N'aborte que les runs du compte appelant (PATCH /settings). */
  abortUser(userId: string) {
    for (const entry of this.active.values())
      if (entry.userId === userId)
        entry.controller.abort(
          new Error('Run stopped because settings changed.'),
        );
  }
  async tick() {
    try {
      await this.runTick();
    } catch {
      // Store errors must not become unhandled interval promise rejections.
      // Do not log task content, provider responses, or database details.
      console.error(
        'Background runner tick failed; will retry on the next tick.',
      );
    }
  }
  private async runTick() {
    if (this.active.size) return;
    const claim = this.store.claim();
    if (!claim) return;
    // L'exécution est portée par le propriétaire de la tâche : réglages,
    // mémoires, événements, finish/fail ne voient que son monde.
    const scoped = this.store.forUser(claim.userId);
    const controller = new AbortController();
    this.active.set(claim.id, { controller, userId: claim.userId });
    const ownershipCheck = setInterval(() => {
      try {
        if (!scoped.owns(claim))
          controller.abort(new Error('Run permission or lease was revoked.'));
      } catch {
        controller.abort(new Error('Run ownership check failed.'));
      }
    }, 100);
    const runTimeoutMs = this.config.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS;
    const timeout = setTimeout(
      () =>
        controller.abort(
          new Error(
            `La tâche a dépassé la limite de temps (${formatTimeout(runTimeoutMs)}) et a été arrêtée.`,
          ),
        ),
      runTimeoutMs,
    );
    try {
      const settings = scoped.settings();
      const memories = settings.memoryAllowed ? scoped.memories() : [];
      const progress = (text: string) => {
        if (!scoped.owns(claim))
          controller.abort(new Error('Run permission or lease was revoked.'));
        controller.signal.throwIfAborted();
        scoped.event(claim.id, claim.lease, text);
      };
      const result = this.execute
        ? await this.execute(claim, memories, controller.signal, progress)
        : await research(
            claim.prompt,
            memories,
            this.config,
            controller.signal,
            progress,
          );
      controller.signal.throwIfAborted();
      scoped.finish(claim, result);
    } catch (error) {
      scoped.fail(
        claim,
        error instanceof Error ? error.message : 'Unexpected research failure.',
      );
    } finally {
      clearInterval(ownershipCheck);
      clearTimeout(timeout);
      this.active.delete(claim.id);
    }
  }
}
