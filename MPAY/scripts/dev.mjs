import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const preview = args.includes('--demo-preview');
const flags = args
  .filter((argument) => !['--strictPort', '--demo-preview'].includes(argument))
  .map((argument) => (argument === '--host' ? '--hostname' : argument));
const env = preview
  ? {
      ...process.env,
      DATABASE_URL: '',
      MPAY_DEMO: 'true',
      MPAY_PREVIEW_DB: process.env.MPAY_PREVIEW_DB || './.mpay-preview',
    }
  : process.env;
const child = spawn(
  process.execPath,
  [require.resolve('next/dist/bin/next'), 'dev', ...flags],
  { stdio: 'inherit', env },
);
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => child.kill(signal));
child.on('exit', (code) => {
  process.exitCode = code ?? 0;
});
