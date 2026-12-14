/**
 * Startup milestone logging. Every milestone is tagged `[Anchor:startup]` so
 * `adb logcat | grep "Anchor:startup"` shows exactly where boot stalls â€” a
 * production blank screen must never be silent.
 */
type Level = 'INFO' | 'WARN' | 'ERROR';

const PREFIX = '[Anchor:startup]';

export function consoleLog(level: Level, message: string): void {
  const line = `${PREFIX} ${message}`;
  if (level === 'ERROR') {
    console.error(line);
  } else if (level === 'WARN') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

export function startupLog(message: string): void {
  consoleLog('INFO', message);
}
