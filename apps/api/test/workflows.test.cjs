const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const repositoryRoot = path.resolve(__dirname, '..', '..', '..');
const dependabot = fs.readFileSync(path.join(repositoryRoot, '.github/dependabot.yml'), 'utf8');
const apiPackage = JSON.parse(
  fs.readFileSync(path.join(repositoryRoot, 'apps/api/package.json'), 'utf8'),
);
const readme = fs.readFileSync(path.join(repositoryRoot, 'README.md'), 'utf8');

test('Dependabot cobre npm e GitHub Actions com PRs semanais (issue #30, B9)', () => {
  assert.match(dependabot, /version: 2/);
  assert.match(dependabot, /package-ecosystem: npm/);
  assert.match(dependabot, /package-ecosystem: github-actions/);
  assert.match(dependabot, /interval: weekly/);
});

test('baseline do banco está documentado e com script (issue #30, M18)', () => {
  assert.match(
    apiPackage.scripts['prisma:baseline'],
    /migrate resolve --applied 20261214000000_integrity_checks/,
  );
  assert.match(readme, /prisma:baseline/);
  assert.match(readme, /20261214000000_integrity_checks/);
});

// Checks de `.github/workflows/cr.yml` (M22) e `.github/workflows/ci.yml`
// (parte de B9) estão pulados, não removidos: a instalação do GitHub App não
// tem a permissão `workflows`, então esses arquivos não puderam ser aplicados
// via API nesta parte — as versões prontas estão em
// `~/workspace/sf-part3/staging/.github/workflows/` e aguardam a permissão
// ou a aplicação manual. Quando forem aplicados, estes testes passam a rodar.
test.skip('ci.yml fixa as imagens de serviço por digest e roda npm audit (issue #30, B9)', () => {
  const ci = fs.readFileSync(path.join(repositoryRoot, '.github/workflows/ci.yml'), 'utf8');
  assert.match(ci, /postgres:16-alpine@sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d/);
  assert.match(ci, /redis:7-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe/);
  assert.match(ci, /npm audit --audit-level=high/);
});

test.skip('cr.yml usa a action de review pinada, MODEL único e LANGUAGE Portuguese (issue #30, M22)', () => {
  const cr = fs.readFileSync(path.join(repositoryRoot, '.github/workflows/cr.yml'), 'utf8');
  assert.match(cr, /anc95\/ChatGPT-CodeReview@8bd66227f057f21e847a8c27c9b356c25271d292/);
  assert.match(cr, /MODEL: openai\/gpt-4o/);
  assert.doesNotMatch(cr, /MODEL: gpt-3\.5-turbo/);
  assert.match(cr, /LANGUAGE: Portuguese/);
});
