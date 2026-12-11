# NEXORA VENDAS — pacote organizado

Código-fonte exportado do repositório GitHub em 10/12/2026.

## Como executar
1. Instale Node.js (versão LTS).
2. No terminal, dentro desta pasta, execute `npm install`.
3. Execute `npm run dev` para iniciar o ambiente de desenvolvimento.
4. Execute `npm run build` para verificar a compilação.

## Estrutura
- `src/`: código principal do aplicativo.
- `backups/`: cópias antigas preservadas; não são importadas pelo aplicativo.
- `package.json`: dependências e comandos.

## Atenção para a próxima IA/desenvolvedor
- Preserve os arquivos originais e faça alterações incrementais.
- `src/Routes.tsx` está presente, mas a versão atual de `src/App.tsx` não o importa nem apresenta a tela de Rotas no menu. Verificar e integrar somente após revisar o comportamento desejado.
- O aplicativo usa `localStorage` no estado atual; isso não substitui backend/autenticação e sincronização multiusuário para uma versão comercial.
- Não assumir que funcionalidades descritas no documento de requisitos já estão implementadas. Auditar o código antes de prometer qualquer recurso.
- `backups/` contém versões anteriores para consulta e recuperação.
