/**
 * Versão e SHAs git blob dos catálogos versionados no código (issue #30, M16).
 *
 * O teste de contrato `apps/api/test/catalogue-contract.test.cjs` confere que
 * os SHAs abaixo batem com o conteúdo atual dos arquivos no repositório: se
 * alguém editar um catálogo sem atualizar este arquivo (e a versão), o teste
 * falha. Ao mudar um catálogo de propósito, incremente
 * `NINJA_CATALOGUE_VERSION` e atualize o SHA do arquivo alterado.
 *
 * SHAs obtidos via API do GitHub na branch `fix/infra-web-issues-30-part3`
 * (head d34f830), em 2026-12-05.
 */
export const NINJA_CATALOGUE_VERSION = 1;

/**
 * SHA git blob de cada arquivo de catálogo. `ninja` é null: o arquivo
 * `apps/api/src/roster/ninja-catalogue.ts` é um link simbólico e o
 * `get_file_contents` da API devolve erro ("not a valid internal symbolic
 * link target") em vez do conteúdo — o SHA dele não pôde ser obtido via
 * API. O conteúdo foi conferido por outro meio (20 ninjas) e o teste de
 * contrato confere o tamanho do catálogo, mas não o SHA desse arquivo.
 */
export const CATALOGUE_BLOB_SHAS: {
  ninja: string | null;
  item: string;
  talent: string;
  recipe: string;
  mission: string;
} = {
  ninja: null,
  item: '59616b7ea2e8e311790a566c30a132dc649d4e9d',
  talent: 'c13a12709cc98b73e3013146ac16a7bfd2bf033a',
  recipe: '0c4cbee33a5854c3857bf5e03c325196e834348d',
  mission: 'bebb5275c5c9331fded99d8188166680562e6dfc',
};
