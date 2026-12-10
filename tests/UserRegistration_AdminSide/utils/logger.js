import runSettings from '../config/runSettings.json' with { type: 'json' };

const levels = { debug: 0, info: 1, warn: 2, error: 3 };
const configuredLevel = process.env.LOG_LEVEL || runSettings.logLevel || 'info';
const threshold = levels[configuredLevel] ?? levels.info;

function write(level, message) {
  if (levels[level] < threshold) return;
  const prefix = `[${new Date().toISOString()}] [${level.toUpperCase()}]`;
  const output = `${prefix} ${message}`;
  if (level === 'warn') console.warn(output);
  else if (level === 'error') console.error(output);
  else console.log(output);
}

export const logger = {
  debug: (message) => write('debug', message),
  info: (message) => write('info', message),
  warn: (message) => write('warn', message),
  error: (message) => write('error', message),
  section(title) {
    if (levels.info < threshold) return;
    const line = '='.repeat(72);
    console.log(`\n${line}\n${title}\n${line}`);
  },
};
