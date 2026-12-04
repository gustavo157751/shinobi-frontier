const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repositoryRoot = path.resolve(__dirname, '../../..');

function readDatabaseUrl(filePath) {
  if (!fs.existsSync(filePath)) return undefined;
  const line = fs.readFileSync(filePath, 'utf8')
    .split(/\r?\n/)
    .find((entry) => /^\s*DATABASE_URL\s*=/.test(entry));
  if (!line) return undefined;

  const value = line.slice(line.indexOf('=') + 1).trim();
  if ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value || undefined;
}

function configureDatabaseUrl() {
  if (process.env.DATABASE_URL) return;

  const configuredUrl = readDatabaseUrl(path.join(repositoryRoot, '.env')) ??
    readDatabaseUrl(path.join(repositoryRoot, 'apps', 'api', '.env'));
  if (configuredUrl) {
    process.env.DATABASE_URL = configuredUrl;
    return;
  }

  // O .env.example só serve para o banco local de desenvolvimento: fora de
  // dev, DATABASE_URL tem que ser explícita — nunca use a URL de exemplo
  // (que agora é só um marcador) em teste, staging ou produção.
  const nodeEnv = process.env.NODE_ENV ?? '';
  if (nodeEnv !== '' && nodeEnv !== 'development') {
    throw new Error('Defina DATABASE_URL explicitamente fora do ambiente de desenvolvimento.');
  }

  const exampleUrl = readDatabaseUrl(path.join(repositoryRoot, '.env.example'));
  if (!exampleUrl || exampleUrl.includes('CHANGE_ME')) {
    throw new Error('DATABASE_URL ausente. Configure-a no arquivo .env antes de migrar (copie .env.example para .env e gere valores próprios).');
  }
  process.env.DATABASE_URL = exampleUrl;
  console.warn('DATABASE_URL não definida; usando o PostgreSQL local do .env.example (somente desenvolvimento). Inicie-o com docker compose up -d.');
}

function findPrismaCli() {
  const packageFiles = [
    path.join(repositoryRoot, 'apps', 'api', 'node_modules', 'prisma', 'package.json'),
    path.join(repositoryRoot, 'node_modules', 'prisma', 'package.json'),
  ];

  for (const packageFile of packageFiles) {
    if (!fs.existsSync(packageFile)) continue;
    const metadata = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
    const entry = typeof metadata.bin === 'string' ? metadata.bin : metadata.bin?.prisma;
    if (!entry) continue;

    const cliPath = path.resolve(path.dirname(packageFile), entry);
    if (fs.existsSync(cliPath)) return cliPath;
  }
  return undefined;
}

function main() {
  try {
    configureDatabaseUrl();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
    return;
  }

  let prismaCli;
  try {
    prismaCli = findPrismaCli();
  } catch {
    console.error('Não foi possível localizar o executável do Prisma. Execute npm ci na raiz do repositório.');
    process.exitCode = 1;
    return;
  }
  if (!prismaCli) {
    console.error('Prisma CLI não encontrado. Execute npm ci na raiz do repositório.');
    process.exitCode = 1;
    return;
  }

  const result = spawnSync(process.execPath, [prismaCli, ...process.argv.slice(2)], {
    cwd: path.resolve(__dirname, '..'),
    env: process.env,
    stdio: 'inherit',
  });
  if (result.error) {
    console.error(result.error.message);
    process.exitCode = 1;
  } else {
    process.exitCode = result.status ?? 1;
  }
}

if (require.main === module) main();

module.exports = { configureDatabaseUrl, findPrismaCli, readDatabaseUrl };
