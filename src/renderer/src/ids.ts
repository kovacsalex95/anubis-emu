export function newId(prefix: 'w' | 't' | 'ws'): string {
  return `${prefix}-${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;
}
