# 💰 Orçamento da Família

App de orçamento doméstico de **Matheus, Amanda & Mavie**: receitas, despesas, contas bancárias, cartões e faturas, empréstimos, investimentos, recorrentes, calendário, relatórios e lembretes no iPhone.

- **App:** `https://matheus10ribeiro-star.github.io/or-amento-fam-lia-/`
- **Dados:** ficam no Firebase (Google), protegidos por login. Só os e-mails liberados no app entram.
- **Este repositório é público, mas não tem dados nem fotos** — só o código.

---

## Configuração (uma vez só, ~15 minutos)

### 1. Criar o projeto no Firebase
1. Acesse https://console.firebase.google.com e entre com sua conta Google.
2. **Criar um projeto** → nome: `orcamento-familia` → pode desativar o Google Analytics → **Criar projeto**.

### 2. Ativar o login
1. Menu **Criação → Authentication → Vamos começar**.
2. Em **Método de login**, ative **Google** (escolha seu e-mail de suporte) e **E-mail/senha**.
3. Em **Configurações → Domínios autorizados → Adicionar domínio**: `matheus10ribeiro-star.github.io`

### 3. Criar o banco de dados
1. **Criação → Firestore Database → Criar banco de dados**.
2. Local: `southamerica-east1 (São Paulo)` → **Iniciar no modo de produção**.
3. Aba **Regras**: apague tudo, cole o conteúdo do arquivo [`firestore.rules`](firestore.rules) deste repositório e clique em **Publicar**.

### 4. Ligar o app ao Firebase
1. No Firebase, ⚙ **Configurações do projeto → Geral → Seus apps → ícone `</>` (Web)** → apelido `orcamento` → **Registrar app**.
2. Copie o bloco `firebaseConfig = { ... }` que aparece.
3. Aqui no GitHub, abra [`firebase-config.js`](firebase-config.js), clique no lápis ✏️, substitua os valores pelos seus e clique em **Commit changes**. Em 1–2 minutos o app atualiza sozinho.

### 4.1 Ativar a IA que lê os comprovantes (grátis)
1. No Firebase, menu **IA → AI Logic → Vamos começar**.
2. Escolha **Gemini Developer API** (não precisa de cartão) e confirme.
3. Pronto: no app, toque em **📷** (ou "Anexar comprovante" ao lançar) e a IA preenche descrição, valor, data, categoria e tipo. Tudo continua editável.

### 5. Primeiro acesso
1. Abra o link do app e entre (Google ou e-mail/senha). **A primeira pessoa que entra vira dona da lista de acesso.**
2. Em **Configurações → Quem tem acesso**, adicione o e-mail da Amanda.
3. Traga os dados antigos: na versão anterior, **Configurações → Baixar backup (.json)**; aqui, **Restaurar backup**.
4. Carregue as fotos em **Configurações → Fotos da família**.

### 6. Calendário do iPhone (lembretes automáticos)
1. No Firebase: ⚙ **Configurações do projeto → Contas de serviço → Gerar nova chave privada** (baixa um arquivo `.json`).
2. Aqui no GitHub: **Settings → Secrets and variables → Actions → New repository secret**
   - Name: `FIREBASE_SA`
   - Secret: cole **todo** o conteúdo do arquivo `.json`
3. Apague o arquivo `.json` do seu computador depois disso.
4. No app: **Configurações → Lembretes e Calendário do iPhone → Criar endereço da agenda**.
5. Em até 1 hora, toque em **📲 Adicionar ao Calendário do iPhone** (no iPhone). Deixe **"Remover Alertas" desligado**.

Cada conta a pagar, parcela, fatura e aporte aparece no dia do vencimento, com aviso às 9h do dia anterior e às 9h do dia. A agenda é atualizada a cada hora (GitHub Actions).

### 7. Instalar como app no iPhone
No Safari, abra o link → botão **Compartilhar** → **Adicionar à Tela de Início** (o app também mostra esse passo a passo em **📲 Instalar no iPhone**).

### 8. Avisar o outro quando alguém lançar algo
1. Cada um instala o app gratuito **ntfy** (App Store).
2. No Orçamento: **Configurações → Avisos no celular → Ativar avisos neste celular** e copie o tópico.
3. No ntfy: **+** → cole o tópico → **Subscribe**.
Quando o Matheus lança uma despesa, chega um aviso no celular da Amanda (e vice-versa). As mensagens passam pelo servidor público ntfy.sh; o tópico é secreto.

---

## Como funciona
| Arquivo | Para quê |
|---|---|
| `index.html` | o app inteiro |
| Comprovantes | fotos guardadas no próprio Firestore (em partes), sem ocupar a memória do celular |
| `firebase-config.js` | ligação com o seu projeto Firebase |
| `firestore.rules` | quem pode ler/gravar (só e-mails da lista) |
| `.github/workflows/publicar.yml` | publica o site e gera a agenda `.ics` de hora em hora |
| `scripts/build-ics.mjs` | monta a agenda a partir do Firebase |

> O endereço da agenda é secreto (como o "endereço secreto" do Google Agenda). Se vazar, gere um novo no app.
