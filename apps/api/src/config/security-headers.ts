/**
 * Headers de segurança (issue #30, M13) — middleware próprio, sem helmet:
 * o helmet não está instalado e o lockfile não pode ser atualizado via API
 * (o CI usa `npm ci`), então nenhuma dependência nova entra neste PR.
 * A CSP do documento fica em `apps/web/index.html` (meta tag).
 */
export const SECURITY_HEADERS: Record<string, string> = {
  // Só em HTTPS o navegador aplica; em HTTP local é ignorado sem quebrar nada.
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

type HeadersResponse = { setHeader(name: string, value: string): unknown };
type NextFunction = () => void;

export function securityHeadersMiddleware(
  _req: unknown,
  res: HeadersResponse,
  next: NextFunction,
): void {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    res.setHeader(name, value);
  }
  next();
}
