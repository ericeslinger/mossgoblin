/**
 * A callable's error as the server worded it: the Firebase client adds
 * the HTTP status to every message (" [429]"), which is not for the
 * gardener (#174).
 */
export function callableMessage(err: unknown): string {
  const message = (err as { message?: unknown } | null)?.message;
  return typeof message === 'string' ? message.replace(/ \[\d{3}\]$/, '') : '';
}
