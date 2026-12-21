import { observeCaught } from './observability.js';
export function createShutdown(options: {
  stopRunner: () => void;
  stopPlatform: () => Promise<void>;
  closeServer: () => Promise<void>;
  /** Ferme les stores SQLite (Store, WorkspaceStore, runner agentique). */
  closeStores?: () => void;
  exit: (code: number) => void;
  report: (operation: string, error: unknown) => void;
  timeoutMs?: number;
}) {
  let pending: Promise<void> | undefined;
  return () =>
    (pending ??= (async () => {
      let failed = false;
      const report = (operation: string, error: unknown) => {
        failed = true;
        options.report(operation, error);
      };
      try {
        options.stopRunner();
      } catch (error) {
        observeCaught('shutdown', 'createShutdown', error);
        report('Stopping scheduler failed', error);
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          report('Shutdown deadline exceeded', new Error('Timeout'));
          resolve();
        }, options.timeoutMs ?? 8000);
      });
      const settle = async (operation: string, action: () => Promise<void>) => {
        try {
          await action();
        } catch (error) {
          observeCaught('shutdown', 'settle', error);
          report(operation, error);
        }
      };
      await Promise.race([
        Promise.all([
          settle('Stopping Channels failed', options.stopPlatform),
          settle('Closing HTTP server failed', options.closeServer),
        ]),
        deadline,
      ]);
      clearTimeout(timer);
      // Après l'arrêt du serveur : plus aucune requête n'ouvre de transaction,
      // les stores peuvent être fermés sans risque. Idempotent via `pending`
      // (2e appel = même promesse, pas de double-close).
      if (options.closeStores) {
        try {
          options.closeStores();
        } catch (error) {
          observeCaught('shutdown', 'createShutdown', error);
          report('Closing stores failed', error);
        }
      }
      options.exit(failed ? 1 : 0);
    })());
}
