import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Issue #30, B4: sem `envDir` customizado. Antes o Vite lia variáveis do
// diretório raiz do repositório, então qualquer `VITE_*` no `.env` da raiz
// (ou um segredo colocado ali por engano) era embutido no bundle do web.
// Agora só `apps/web/.env` é lido — onde já vive o `VITE_API_URL`.
export default defineConfig({
  plugins: [react()],
});
