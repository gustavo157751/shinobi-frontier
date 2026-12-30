'use strict';

/**
 * start:dev sem Nest CLI.
 *
 * O TypeScript 7 não expõe a API programática do compilador que o
 * `nest start --watch` exige (mesmo motivo do build ter saído do Nest
 * CLI no PR #80). Aqui o watch é só Node puro:
 *
 *   tsc -p tsconfig.build.json --watch   (recompila ao salvar)
 *   node --watch dist/main.js            (reinicia a API a cada emit)
 *
 * A API só sobe depois da primeira compilação sem erros; erro de
 * compilação depois disso aparece no terminal sem matar o watcher.
 * Ctrl+C encerra os dois processos.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const apiRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(apiRoot, '..', '..');
const entryPoint = path.join(apiRoot, 'dist', 'main.js');

function resolveTsc() {
  try {
    return require.resolve('typescript/bin/tsc', { paths: [apiRoot, repoRoot] });
  } catch {
    return null;
  }
}

const tscBin = resolveTsc();
if (!tscBin) {
  console.error(
    '[dev] TypeScript não encontrado em node_modules — rode `npm install` na raiz do repo.',
  );
  process.exit(1);
}

let app = null;
let shuttingDown = false;

function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (app && !app.killed) app.kill('SIGTERM');
  if (!compiler.killed) compiler.kill('SIGTERM');
  // Dá um instante para os filhos encerrarem antes de sair.
  setTimeout(() => process.exit(code), 300).unref();
}

function startApp() {
  if (app || shuttingDown) return;
  console.log('[dev] Primeira compilação ok — subindo a API (node --watch).');
  app = spawn(process.execPath, ['--watch', entryPoint], {
    cwd: apiRoot,
    stdio: 'inherit',
    env: process.env,
  });
  app.on('exit', (code, signal) => {
    app = null;
    if (!shuttingDown) {
      console.error(`[dev] API encerrou (código ${code ?? signal}).`);
      shutdown(code ?? 1);
    }
  });
}

const compiler = spawn(
  process.execPath,
  [tscBin, '-p', 'tsconfig.build.json', '--watch', '--preserveWatchOutput'],
  { cwd: apiRoot, stdio: ['ignore', 'pipe', 'pipe'], env: process.env },
);

let compilerOutput = '';
function onCompilerData(chunk, stream) {
  stream.write(chunk);
  if (app) return;
  compilerOutput += chunk.toString();
  // tsc --watch anuncia o fim de cada ciclo; só sobe a API quando o
  // ciclo fecha sem erros e o entry point existe.
  if (/Found 0 errors/.test(compilerOutput) && fs.existsSync(entryPoint)) {
    startApp();
  }
  // Evita acumular a saída inteira da sessão.
  if (compilerOutput.length > 8192) {
    compilerOutput = compilerOutput.slice(-4096);
  }
}

compiler.stdout.on('data', (chunk) => onCompilerData(chunk, process.stdout));
compiler.stderr.on('data', (chunk) => onCompilerData(chunk, process.stderr));
compiler.on('error', (err) => {
  console.error(`[dev] Falha ao iniciar o tsc: ${err.message}`);
  shutdown(1);
});
compiler.on('exit', (code, signal) => {
  if (!shuttingDown) {
    console.error(`[dev] tsc --watch encerrou (código ${code ?? signal}).`);
    shutdown(code ?? 1);
  }
});

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
