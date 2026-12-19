import type { Message } from '@ag-ui/core';

/** Last assistant message of a completed turn, or throw the run error. */
export function currentTurnText(messages: Message[], error?: Error): string {
  if (error) throw error;
  const content = messages
    .filter((message) => message.role === 'assistant')
    .at(-1)?.content;
  if (typeof content !== 'string' || !content.trim())
    throw new Error('The current compute turn returned no assistant response.');
  return content;
}

/**
 * Attend qu'une conversation ne soit plus en cours de run (autre tâche
 * planifiée, ou l'utilisateur en train d'écrire). Sans cette attente, un
 * tour headless échouait sur « Thread already running ».
 */
export async function waitForIdleThread(
  isRunning: () => Promise<boolean>,
  signal: AbortSignal,
  pollMs = 1000,
): Promise<void> {
  while (await isRunning()) {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, pollMs);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }
  signal.throwIfAborted();
}
