# NEXORA VENDAS — Runbook de Autenticação (v8.7, Etapa 3)

Guia de configuração do Supabase Auth para o NEXORA VENDAS: confirmação de
e-mail, recuperação de senha, URLs de retorno, modelos de e-mail em pt-BR,
limites de envio e roteiro de teste ao vivo.

> Sem SQL novo neste runbook. Nada aqui muda banco, RLS ou cobrança.
> O painel do Supabase do Ailton está em português; os nomes em inglês
> aparecem entre parênteses quando ajudam a encontrar o item.

## 1. Confirmar e-mail (Confirm email)

Caminho: **Autenticação → Entrar / Fornecedores → E-mail**
(Authentication → Providers → Email).

- **Confirm email: LIGADO.** Com ele ligado, quem cria conta precisa
  abrir o link enviado por e-mail antes de entrar. O app já trata isso:
  tela "Aguardando confirmação", botão "Reenviar confirmação" com espera
  de 60 segundos e mensagem neutra (não revela se o e-mail já tem conta).
- **Allow new users to sign up: LIGADO** (permitir novos cadastros).
- Google continua desligado nesta etapa (login só e-mail e senha).

Se "Confirm email" for desligado um dia, o cadastro entra direto com
sessão — o app também trata esse caso. A decisão atual é manter ligado.

## 2. Site URL e Redirect URLs (allowlist)

Caminho: **Autenticação → Configuração de URL**
(Authentication → URL Configuration).

- **Site URL**: endereço principal do app em produção
  (ex.: `https://app.nexoravendas.com.br` — usar o domínio real quando
  existir; até lá, o endereço de desenvolvimento em uso).
- **Redirect URLs**: lista de endereços para onde os links de e-mail
  podem voltar. O app pede retorno para a origem atual
  (`window.location.origin`), então **cada origem usada precisa estar
  na lista**, senão o link cai na Site URL ou é recusado:

  | Ambiente | Exemplo de Redirect URL |
  | --- | --- |
  | Produção | `https://app.nexoravendas.com.br/**` |
  | Localhost | `http://localhost:5173/**` (e a porta em uso, ex. `5176`) |
  | Codespaces | `https://<nome-do-codespace>-5176.app.github.dev/**` |

  Atenção: **o endereço do Codespaces muda** quando o ambiente é
  recriado ou a porta muda. Se o link de confirmação/recuperação parar
  de voltar para o app, confira esta lista primeiro e adicione a origem
  nova (não apague as antigas sem necessidade).

- Nunca coloque chave secreta (`service_role`) em URL, no app ou neste
  documento. O app usa só a chave anônima (`VITE_SUPABASE_ANON_KEY`).

## 3. Modelos de e-mail em pt-BR (templates)

Caminho: **Autenticação → Modelos de e-mail** (Authentication → Email
Templates). Traduzir pelo menos **Confirm signup** e **Reset password**.
Manter a variável `{{ .ConfirmationURL }}` exatamente como está — é o
link que o app reconhece ao voltar.

### Confirm signup — assunto

```
Confirme sua conta no NEXORA VENDAS
```

### Confirm signup — corpo (sugestão)

```html
<h2>Bem-vindo ao NEXORA VENDAS!</h2>
<p>Confirme seu e-mail para ativar sua conta:</p>
<p><a href="{{ .ConfirmationURL }}">Confirmar meu e-mail</a></p>
<p>Se você não criou esta conta, ignore este e-mail.</p>
```

### Reset password — assunto

```
Recuperação de senha do NEXORA VENDAS
```

### Reset password — corpo (sugestão)

```html
<h2>Recuperação de senha</h2>
<p>Recebemos um pedido para criar uma nova senha da sua conta:</p>
<p><a href="{{ .ConfirmationURL }}">Criar nova senha</a></p>
<p>O link vale por tempo limitado e só pode ser usado uma vez.
Se você não pediu, ignore este e-mail — sua senha continua a mesma.</p>
```

Ao abrir o link de recuperação, o app mostra **só** a tela de nova
senha (sem menu e sem dados) até a troca ser concluída ou cancelada.

## 4. SMTP: limites e decisão para produção

- O envio de e-mail **embutido** do Supabase é só para desenvolvimento:
  tem limite baixo de mensagens por hora e pode cair em spam. Serve
  para os testes em sandbox, **não** para clientes reais.
- **Decisão para produção (antes de abrir cadastro ao público):**
  configurar SMTP próprio em **Configurações do projeto →
  Autenticação → SMTP** (Project Settings → Authentication → SMTP
  Settings) com um provedor de e-mail transacional e domínio próprio
  com SPF/DKIM. Sem isso, confirmação e recuperação falham por limite
  ("Muitas tentativas em pouco tempo" no app).
- O app já traduz limite de envio (rate limit) e usa espera visual de
  60 segundos no reenvio, mas isso não substitui o SMTP de produção.

## 5. Roteiro de teste ao vivo (sandbox, nesta ordem)

Fazer no navegador, com o app de desenvolvimento aberto. Não pular
etapas; anotar o resultado de cada uma.

1. **Cadastro com confirmação**
   - Conta e nuvem → Criar conta (nome, e-mail novo, senha 6+).
   - Esperado: "Aguardando confirmação do e-mail", sem entrar na conta.
   - Abrir o e-mail, clicar no link.
   - Esperado: volta ao app já logado, na tela Conta e nuvem, com aviso
     de e-mail confirmado.
2. **Reenvio e cooldown**
   - Criar outra conta e NÃO confirmar; tentar entrar.
   - Esperado: erro de e-mail não confirmado com botão "Reenviar
     confirmação"; após reenviar, botão mostra contagem de 60s.
   - Link "Não recebi — reenviar" funciona igual.
3. **E-mail já cadastrado (mensagem neutra)**
   - Criar conta de novo com o e-mail do passo 1.
   - Esperado: mesma mensagem neutra de confirmação, sem dizer que a
     conta já existe e sem fingir login. Atalhos Entrar/Esqueci a senha
     continuam disponíveis.
4. **Recuperação de senha**
   - Esqueci a senha → informar e-mail → mensagem neutra.
   - Abrir o link: aparece só a tela "Criar nova senha" (sem menu/dados).
   - Recarregar a página: continua na tela de nova senha.
   - Senha igual à atual: erro claro. Senha nova válida: entra na conta
     com aviso de senha alterada.
   - Repetir e cancelar: sai da conta e volta para dados locais.
   - Abrir o mesmo link de novo: erro de link expirado/usado, com
     opção de pedir novo link.
5. **Separação de contas no aparelho**
   - Logado na conta A, criar um cliente. Sair (se houver pendência, o
     app avisa que ela fica guardada separada).
   - Sem login: o cliente da conta A não aparece.
   - Entrar na conta B: cliente da A não aparece; aviso de troca de
     conta sem mostrar dados da A.
   - Voltar para a conta A: cliente continua lá.
6. **Adoção de dados antigos/locais**
   - Com dados antigos (antes das contas) ou locais sem conta, entrar
     numa conta: aparece aviso persistente com contagens e opções
     adotar / decidir depois / exportar backup.
   - Decidir depois: aviso continua (compacto) e nada é misturado.
   - Adotar: registros entram na conta; conflitos são contados e os da
     conta vencem; dados antigos continuam guardados como arquivo.
7. **Operação bloqueada (órfã)**
   - Venda cujo cliente é de outra conta: sincronizar.
   - Esperado: o resto sincroniza; a venda fica listada como bloqueada
     com motivo em pt-BR em Conta e nuvem e no indicador de
     sincronização, com ações tentar de novo / baixar / exportar /
     remover da fila (remover nunca apaga o registro).
   - Nunca aparece "Sincronizado" com operação bloqueada.
8. **Sessão expirada e offline**
   - Com sessão expirada sem pedir para sair: banner avisa, dados da
     conta visíveis, sincronização parada; fechar e reabrir sem login
     não mostra dados da conta.
   - Offline com sessão válida: trabalha local normalmente e sincroniza
     quando a internet voltar.

## 6. Problemas comuns

| Sintoma | Causa provável | Onde conferir |
| --- | --- | --- |
| Link do e-mail abre outro endereço | Origem fora da allowlist | Redirect URLs (seção 2) |
| E-mail não chega | Spam ou limite do SMTP embutido | Caixa de spam; seção 4 |
| "Muitas tentativas em pouco tempo" | Rate limit de envio | Aguardar 1 minuto; SMTP próprio em produção |
| Link expirado ao abrir | Link antigo ou já usado | Pedir novo link na tela do app |
| Entrou mas plano mostra Gratuito | Perfil ainda não confirmado ou sem linha | Banner de perfil + "Tentar de novo" em Conta e nuvem |
