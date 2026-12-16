# NEXORA VENDAS — roteiro v8.10.1 (correções da auditoria)

Rodada mínima aprovada: A1 (e-mail forjado), A2 (upgrade Pix) e textos
honestos. Nada publica sem aprovação, um passo por vez.

## Ordem (sandbox primeiro)

1. Aplicar o pacote no Codespaces (`cp -a` como sempre) e conferir
   `ls docs/migracao-auditoria-v8-10-1.sql`. **Sem commit/push ainda**
   (a Vercel publicaria no site antes da bateria).
2. No Editor SQL do Supabase de **desenvolvimento**, rodar a conferência
   de divergências (só leitura):

   ```sql
   select p.id, p.email as perfil, u.email as conta
   from public.profiles p
   join auth.users u on u.id = p.id
   where p.email is null or lower(p.email) <> lower(u.email);
   ```

   Anotar o resultado (a migração corrige para o e-mail da conta).
3. Rodar `docs/migracao-auditoria-v8-10-1.sql` no mesmo projeto.
   Conferência final: 0 divergências e índice `profiles_email_unique`.
4. Republicar as funções no projeto de desenvolvimento (o fallback por
   e-mail saiu e a proteção A2 é compartilhada):

   ```
   npx supabase functions deploy asaas-checkout asaas-billing asaas-worker asaas-webhook asaas-scheduler --project-ref bzzcqtckzfodtfzldqhm
   ```

5. Bateria curta em sandbox:
   - Conta nova cria perfil normal e entra no app (e-mail certo passa).
   - Upgrade Pix: conta Profissional (cartão sandbox) assina Premium no
     Pix, **não paga**, clica em "Atualizar status" e clica em assinar de
     novo — a fatura Pix continua a mesma e a assinatura nova **não** é
     cancelada; plano continua Profissional.
   - Paga o Pix (confirmar recebimento na Asaas sandbox): plano vira
     Premium e a assinatura antiga é encerrada.
   - Página de venda e Planos: Pix mencionado, sem "MAIS ESCOLHIDO",
     Premium sem suporte exclusivo.
6. Só com a bateria ok e aprovação: migração + redeploy das 5 funções
   em **produção** (`fkjkzwaqizidlupcixxh`), depois commit/push
   (a Vercel republica o site) e conferência no site.

## Observações

- A migração corrige `profiles.email` divergente/nulo para o e-mail de
  `auth.users`; não apaga dados nem mexe em plano/vínculos.
- Se a migração parar com "e-mail duplicado", não forçar: conferir os
  perfis duplicados antes (o roteiro de leitura do passo 2 ajuda).
- Premium continua existindo como apoio maior, sem diferencial
  inventado; decisão de manter/retirar fica para depois, sem travar.
