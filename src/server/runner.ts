import {
  incrementCounter,
  observeCaught,
  observeError,
  recordEvent,
  setGauge,
} from './observability.js';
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
/** Renouvellement du bail d'une tâche en cours (bail initial : 3 min). */
const LEASE_RENEW_MS = 60_000;
export interface RunnerOptions {
  /** Tâches planifiées exécutées en parallèle (défaut 1). Env SCHEDULER_CONCURRENCY. */
  concurrency?: number;
}
export class Runner {
  private timer?: ReturnType<typeof setInterval>;
  private readonly concurrency: number;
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
    options: RunnerOptions = {},
  ) {
    const wanted = Math.floor(options.concurrency ?? 1);
    this.concurrency = Number.isFinite(wanted) && wanted >= 1 ? wanted : 1;
  }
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
    } catch (error) {
      // Store errors must not become unhandled interval promise rejections.
      // Do not log task content, provider responses, or database details.
      observeError('runner', 'tick_failed', error);
      console.error(
        'Background runner tick failed; will retry on the next tick.',
      );
    }
  }
  /**
   * Réclame des tâches tant qu'il reste des places, puis attend celles
   * lancées par ce tick. Les ticks suivants (intervalle 1 s) comblent les
   * places libérées sans attendre la fin des runs longs.
   */
  private async runTick() {
    const launched: Promise<void>[] = [];
    while (this.active.size < this.concurrency) {
      const claim = this.store.claim();
      if (!claim) break;
      launched.push(this.runClaim(claim));
    }
    if (!launched.length) return;
    const results = await Promise.allSettled(launched);
    if (results.some((result) => result.status === 'rejected'))
      throw new Error('Background run failed.');
  }
  private async runClaim(claim: Claim) {
    // L'exécution est portée par le propriétaire de la tâche : réglages,
    // mémoires, événements, finish/fail ne voient que son monde.
    const scoped = this.store.forUser(claim.userId);
    const controller = new AbortController();
    this.active.set(claim.id, { controller, userId: claim.userId });
    setGauge('tasks_active', this.active.size);
    incrementCounter('task_runs_total', { outcome: 'started' });
    recordEvent('info', 'runner', 'task_run_started', {
      taskId: claim.id,
      userId: claim.userId,
    });
    let lastRenew = Date.now();
    const ownershipCheck = setInterval(() => {
      try {
        if (!scoped.owns(claim))
          controller.abort(new Error('Run permission or lease was revoked.'));
        // Bail renouvelé : avec plusieurs runs en parallèle, un claim
        // concurrent interromprait sinon un run de plus de 3 min.
        else if (Date.now() - lastRenew >= LEASE_RENEW_MS) {
          lastRenew = Date.now();
          scoped.renewLease(claim);
        }
      } catch (error) {
        observeCaught('runner', 'runClaim', error);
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
    let outcome: 'ok' | 'error' = 'error';
    try {
      const settings = scoped.settings();
      const memories =
        settings.memoryAllowed && settings.memoryInjectionEnabled
          ? scoped.memories()
          : [];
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
      outcome = 'ok';
    } catch (error) {
      observeError('runner', 'task_run_failed', error, {
        taskId: claim.id,
        userId: claim.userId,
      });
      scoped.fail(
        claim,
        error instanceof Error ? error.message : 'Unexpected research failure.',
      );
    } finally {
      clearInterval(ownershipCheck);
      clearTimeout(timeout);
      this.active.delete(claim.id);
      setGauge('tasks_active', this.active.size);
      incrementCounter('task_runs_total', { outcome });
      recordEvent(
        outcome === 'ok' ? 'info' : 'error',
        'runner',
        'task_run_finished',
        {
          taskId: claim.id,
          userId: claim.userId,
          outcome,
        },
      );
    }
  }
}
