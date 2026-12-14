# Stock Balance Query Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Substituir a soma de historico truncado por saldos agregados no banco, tornar ajustes atomicos e publicar a snapshot `2.4.1` somente depois de staging aprovado.

**Architecture:** Uma migration aditiva cria a view invoker `stock_balances` e a RPC `record_stock_adjustment_v1`. O repositorio le catalogo e saldos em lotes deterministas, pagina o historico no servidor e propaga erros; os rollouts aplicam somente a migration allowlisted ligada ao SHA e a arvore aprovados.

**Tech Stack:** Next.js 16, TypeScript, Supabase/PostgreSQL, Zod, Vitest, Testing Library, Playwright, pgTAP, Vercel, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-13-stock-balance-query-design.md`

## Global Constraints

- Produto e textos em Portugues; codigo em Ingles; banco em `snake_case`.
- Migration somente aditiva; migrations aplicadas nunca sao reescritas.
- Nenhuma credencial ou registro individual de producao entra em logs ou Git.
- Branch de feature entra em `develop` somente por PR com commits assinados e gates verdes.
- Nenhum PR, merge, migration ou deployment de producao ocorre antes do SHA integrado em `develop` ser deployado e aprovado em staging.
- A release e `2.4.1`; `package.json`, `package-lock.json` e checklist permanecem alinhados.
- A arvore final de `main` deve ser identica a arvore aprovada em staging.

## Review Focus

- Mais de 1.000 movimentos: saldo permanece integral e nao perde ajustes antigos (Tasks 1 e 6).
- Mais de 1.000 produtos/saldos: leitura percorre todos os lotes sem duplicar nem omitir IDs (Task 2).
- Produto sem movimento versus erro remoto: ausencia confirmada resulta em zero; erro bloqueia operacao (Tasks 2 e 3).
- Concorrencia de ajustes: duas remocoes nao conseguem produzir saldo negativo (Task 1).
- Identidade de release: migration, staging, snapshot e `main` usam a mesma arvore autorizada (Tasks 5, 7 e 8).

---

### Task 1: Contrato de saldo e ajuste atomico no PostgreSQL

**Files:**

- Create: `supabase/migrations/20261213120000_create_stock_balances.sql`
- Create: `supabase/tests/database/008_stock_balances.test.sql`
- Create: `scripts/test-stock-adjustment-concurrency.mjs`
- Modify: `scripts/run-database-gate.mjs`

**Interfaces:**

- Produces: view `public.stock_balances(product_id uuid, quantity_on_hand bigint)`.
- Produces: RPC `public.record_stock_adjustment_v1(p_movement_id uuid, p_product_id uuid, p_type stock_movement_type, p_quantity_change integer) returns uuid`.

- [x] **Step 1: Escrever testes pgTAP falhando**

Cobrir existencia e colunas da view, `security_invoker`, grants efetivos, saldo de um produto com 1.001 movimentos, ausencia de linha para produto sem movimento, autorizacao administrativa e rejeicao de saldo negativo. O script de integracao abre duas sessoes e prova que duas remocoes concorrentes nao podem confirmar saldo negativo.

- [x] **Step 2: Executar o teste para confirmar RED**

Run: `npx.cmd supabase test db supabase/tests/database/008_stock_balances.test.sql --local`

Expected: FAIL porque a view e a RPC ainda nao existem.

- [x] **Step 3: Implementar migration aditiva**

Criar a view invoker agregada, revogar `PUBLIC`, `anon` e `authenticated`, conceder `SELECT` a `authenticated`; criar a RPC invoker com identidade autenticada, advisory lock por produto, soma integral e `INSERT` sujeito a RLS.

- [x] **Step 4: Verificar GREEN e reset completo**

Run: `npx.cmd supabase db reset --local --yes`

Run: `npx.cmd supabase test db supabase/tests/database --local`

Run: `node scripts/test-stock-adjustment-concurrency.mjs`

Expected: PASS, incluindo o novo arquivo.

- [x] **Step 5: Commit assinado**

```powershell
git add supabase/migrations/20261213120000_create_stock_balances.sql supabase/tests/database/008_stock_balances.test.sql scripts/test-stock-adjustment-concurrency.mjs scripts/run-database-gate.mjs
git commit -S -m "fix(stock): aggregate balances in database"
```

### Task 2: Repositorios sem truncamento e com erros explicitos

**Files:**

- Modify: `src/modules/products/infra/supabase-product-repository.ts`
- Modify: `src/modules/products/infra/supabase-product-repository.test.ts`
- Modify: `src/modules/stock/application/stock-movement-repository.ts`
- Modify: `src/modules/stock/infra/supabase-stock-movement-repository.ts`
- Modify: `src/modules/stock/infra/supabase-stock-movement-repository.test.ts`

**Interfaces:**

- Produces: `listBalances(): Promise<ListStockBalancesResult>` em lotes de 1.000 ordenados por `product_id`.
- Produces: `findBalanceByProductId(productId: string): Promise<FindStockBalanceResult>`, com ausencia bem-sucedida igual a zero.
- Produces: `listPage(input: StockMovementPageInput): Promise<ListStockMovementsPageResult>`, com `totalCount`.
- Produces: `recordAdjustment(movement: StockMovement): Promise<SaveStockMovementResult>` via `record_stock_adjustment_v1`.
- Preserves: `ProductRepository.list()` mas implementado em lotes de 1.000 com ordenacao `name`, `id`.

- [x] **Step 1: Escrever testes unitarios falhando**

Testar duas paginas de produtos/saldos, desempate por ID, pagina filtrada de movimentos, count exato, zero confirmado sem linha, erro distinto de zero e payload da RPC de ajuste.

- [x] **Step 2: Confirmar RED**

Run: `npx.cmd vitest run src/modules/products/infra/supabase-product-repository.test.ts src/modules/stock/infra/supabase-stock-movement-repository.test.ts`

Expected: FAIL nos novos contratos.

- [x] **Step 3: Implementar contratos e adaptadores Supabase**

Usar `.range()` para lotes, ordenacao deterministica e Zod/validacao de inteiros antes de mapear dados. Nunca retornar sucesso vazio quando houver `error`.

- [x] **Step 4: Confirmar GREEN**

Run: `npx.cmd vitest run src/modules/products/infra/supabase-product-repository.test.ts src/modules/stock/infra/supabase-stock-movement-repository.test.ts`

Expected: PASS.

- [x] **Step 5: Commit assinado**

```powershell
git add src/modules/products/infra/supabase-product-repository.ts src/modules/products/infra/supabase-product-repository.test.ts src/modules/stock/application/stock-movement-repository.ts src/modules/stock/infra/supabase-stock-movement-repository.ts src/modules/stock/infra/supabase-stock-movement-repository.test.ts
git commit -S -m "fix(stock): read complete balance projections"
```

### Task 3: Casos de uso e actions dependentes do saldo agregado

**Files:**

- Modify: `src/modules/stock/application/adjust-stock-use-case.ts`
- Modify: `src/modules/stock/application/adjust-stock-use-case.test.ts`
- Modify: `src/modules/stock/application/adjust-initial-stock-use-case.ts`
- Modify: `src/modules/stock/application/adjust-initial-stock-use-case.test.ts`
- Modify: `src/modules/stock/presentation/adjust-stock-action-service.test.ts`
- Modify: `src/modules/products/presentation/create-product-action-service.test.ts`
- Modify: `src/modules/sales/application/create-sale-use-case.ts`
- Modify: `src/modules/sales/application/create-sale-use-case.test.ts`
- Modify: `src/modules/sales/presentation/create-sale-action-service.test.ts`

**Interfaces:**

- Consumes: `findBalanceByProductId` e `recordAdjustment` da Task 2.
- Produces: os mesmos resultados publicos dos casos de uso atuais, com `formError` quando saldo nao pode ser confirmado.

- [x] **Step 1: Atualizar fakes e escrever testes RED**

Cobrir saldo zero confirmado, falha de leitura, ajuste RPC rejeitado, cadastro com estoque inicial e pre-validacao de venda sem reconstruir historico.

- [x] **Step 2: Confirmar RED**

Run: `npx.cmd vitest run src/modules/stock/application src/modules/stock/presentation/adjust-stock-action-service.test.ts src/modules/products/presentation/create-product-action-service.test.ts src/modules/sales/application/create-sale-use-case.test.ts src/modules/sales/presentation/create-sale-action-service.test.ts`

Expected: FAIL ate os casos de uso usarem o novo contrato.

- [x] **Step 3: Migrar casos de uso**

Remover `calculateStockBalance` dos fluxos com persistencia, propagar erros de leitura e deixar a RPC retornar o movimento confirmado. Manter `finalize_sale_v5` como validacao final da venda.

- [x] **Step 4: Confirmar GREEN**

Repetir o comando da Step 2.

Expected: PASS.

- [x] **Step 5: Commit assinado**

```powershell
git add src/modules/stock/application src/modules/stock/presentation/adjust-stock-action-service.test.ts src/modules/products/presentation/create-product-action-service.test.ts src/modules/sales/application/create-sale-use-case.ts src/modules/sales/application/create-sale-use-case.test.ts src/modules/sales/presentation/create-sale-action-service.test.ts
git commit -S -m "fix(stock): validate operations against projected balances"
```

### Task 4: PDV, produto e estoque com uma unica fonte de saldo

**Files:**

- Modify: `src/app/pdv/page.tsx`
- Modify: `src/app/pdv/page.test.tsx`
- Modify: `src/app/products/[id]/edit/page.tsx`
- Modify: `src/app/products/[id]/edit/page.test.tsx`
- Modify: `src/app/stock/page.tsx`
- Modify: `src/app/stock/page.test.tsx`
- Modify: `src/modules/stock/application/list-stock-movements-summary-use-case.ts`
- Modify: `src/modules/stock/application/list-stock-movements-summary-use-case.test.ts`
- Modify: `src/modules/stock/presentation/stock-movements-overview.tsx`
- Modify: `src/modules/stock/presentation/stock-movements-overview.test.tsx`
- Modify: `src/modules/products/presentation/create-product-action.ts`
- Modify: `src/modules/stock/presentation/adjust-stock-action.ts`
- Modify: `src/modules/sales/presentation/create-sale-action.ts`

**Interfaces:**

- Consumes: saldos e pagina de movimentos da Task 2.
- Produces: `/pdv` e edicao com falha explicita; `/stock?movementPage=&movementType=` com paginacao server-side.

- [x] **Step 1: Escrever testes RED de apresentacao**

Testar mapa de saldos vindo da view, erro de saldo bloqueando PDV/edicao, pagina e filtro de historico, total filtrado, desempate e retorno a pagina 1 ao mudar o tipo.

- [x] **Step 2: Confirmar RED**

Run: `npx.cmd vitest run src/app/pdv/page.test.tsx "src/app/products/[id]/edit/page.test.tsx" src/app/stock/page.test.tsx src/modules/stock/application/list-stock-movements-summary-use-case.test.ts src/modules/stock/presentation/stock-movements-overview.test.tsx`

Expected: FAIL ate as paginas consumirem a projecao.

- [x] **Step 3: Implementar paginas, wiring e historico paginado**

Conservar busca local de saldos; mover apenas o historico para paginacao/filtro server-side. Instanciar o mesmo repositorio nas actions e paginas.

- [x] **Step 4: Confirmar GREEN e acessibilidade basica**

Repetir o comando da Step 2 e executar `npx.cmd vitest run src/modules/sales/presentation/pdv-cart.test.tsx`.

Expected: PASS.

- [x] **Step 5: Commit assinado**

```powershell
git add src/app/pdv src/app/products/[id]/edit src/app/stock src/modules/stock/application/list-stock-movements-summary-use-case.ts src/modules/stock/application/list-stock-movements-summary-use-case.test.ts src/modules/stock/presentation/stock-movements-overview.tsx src/modules/stock/presentation/stock-movements-overview.test.tsx src/modules/products/presentation/create-product-action.ts src/modules/stock/presentation/adjust-stock-action.ts src/modules/sales/presentation/create-sale-action.ts
git commit -S -m "fix(pdv): consume authoritative stock balances"
```

### Task 5: Auditoria remota de saldo sem dados persistentes de teste

**Files:**

- Create: `scripts/verify-stock-balances.mjs`
- Create: `scripts/verify-stock-balances.test.ts`
- Modify: `package.json`

**Interfaces:**

- Produces: `npm run ops:verify-stock-balances -- --environment <staging|production> --confirm-ref <ref>`.
- Produces: `--exercise-over-limit` somente em staging, dentro de uma unica transacao revertida.

- [x] **Step 1: Escrever testes RED do verificador**

Cobrir alvo divergente, credencial ausente, recusa de exercicio mutavel em producao, SQL de staging com `ROLLBACK`, consulta consistente de mismatch/negativos e saida apenas agregada.

- [x] **Step 2: Confirmar RED**

Run: `npx.cmd vitest run scripts/verify-stock-balances.test.ts`

Expected: FAIL porque o script nao existe.

- [x] **Step 3: Implementar verificador e script npm**

Reusar manifesto e Management API. Em producao, consultar somente agregados. Em staging, o exercicio cria produto/movimentos dentro de transacao, valida a view e executa `ROLLBACK` na mesma chamada.

- [x] **Step 4: Confirmar GREEN**

Run: `npx.cmd vitest run scripts/verify-stock-balances.test.ts`

Expected: PASS e nenhuma credencial na saida.

- [x] **Step 5: Commit assinado**

```powershell
git add scripts/verify-stock-balances.mjs scripts/verify-stock-balances.test.ts package.json
git commit -S -m "feat(ops): verify stock balance integrity"
```

### Task 6: Regressao E2E com mais de 1.000 movimentos

**Files:**

- Create: `tests/e2e/stock-balance-scale.spec.ts`
- Modify: `tests/e2e/support/store.ts`
- Modify: `tests/e2e/remote-staging-smoke.spec.ts`
- Modify: `tests/e2e/remote-production-smoke.spec.ts`
- Modify: `scripts/remote-staging-smoke-environment.mjs`
- Modify: `scripts/remote-staging-smoke-environment.test.ts`
- Modify: `scripts/run-remote-staging-smoke.test.ts`

**Interfaces:**

- Consumes: view/RPC da Task 1 e PDV da Task 4.
- Produces: fixture local descartavel com 1.001 movimentos e assercao do saldo integral no PDV e em `/stock`.
- Produces: staging smoke que valida um saldo pela UI com caixa controlado e limpeza por IDs exatos; producao permanece somente leitura e valida `/stock`.

- [x] **Step 1: Escrever cenario E2E RED**

Antes da implementacao, copiar temporariamente o teste para um checkout limpo de `origin/develop` e comprovar que ele falha pelo saldo truncado. No branch da correcao, inserir em lote uma entrada antiga e 1.000 movimentos posteriores cujo recorte antigo produziria saldo errado; abrir caixa local, visitar PDV e estoque e afirmar o saldo integral.

- [x] **Step 2: Confirmar RED contra o comportamento anterior**

Run no checkout de `origin/develop`: `npx.cmd playwright test tests/e2e/stock-balance-scale.spec.ts`

Expected: FAIL antes da migration/runtime novos.

- [x] **Step 3: Ajustar somente helpers necessarios**

Manter IDs unicos e limpeza local pelo reset. Em staging, criar somente fixtures com UUID/prefixo exclusivos, abrir/fechar caixa controlado e remover exclusivamente as linhas criadas pelo teste; em producao, nao criar, atualizar ou excluir nada.

- [x] **Step 4: Confirmar GREEN**

Run: `npx.cmd playwright test tests/e2e/stock-balance-scale.spec.ts`

Expected: PASS.

- [x] **Step 5: Commit assinado**

```powershell
git add tests/e2e/stock-balance-scale.spec.ts tests/e2e/support/store.ts tests/e2e/remote-staging-smoke.spec.ts tests/e2e/remote-production-smoke.spec.ts
git commit -S -m "test(stock): cover balances beyond API row limit"
```

### Task 7: Rollouts allowlisted ligados ao SHA e documentacao

**Files:**

- Modify: `scripts/staging-rollout.mjs`
- Modify: `scripts/staging-rollout.test.ts`
- Modify: `scripts/production-rollout.mjs`
- Modify: `scripts/production-rollout.test.ts`
- Modify: `docs/vercel-cli.md`
- Modify: `docs/runbook-operacional.md`
- Modify: `docs/checklist-go-live.md`

**Interfaces:**

- Produces: fase `apply-release` allowlisted para `20261213120000_create_stock_balances.sql` em staging e producao.
- Produces: verificacao de checkout limpo, `HEAD`, source ref/SHA e hash de arvore antes do bundle.

- [x] **Step 1: Escrever testes RED dos gates**

Cobrir migration unica, fase repetida idempotente, SHA divergente, arvore/checkout sujos, migration inesperada, alvo incorreto, staging nao confirmado e retomada apos migration ja aplicada.

- [x] **Step 2: Confirmar RED**

Run: `npx.cmd vitest run scripts/staging-rollout.test.ts scripts/production-rollout.test.ts`

Expected: FAIL nos novos gates.

- [x] **Step 3: Implementar `apply-release` e atualizar runbooks**

Preservar fases historicas. Exigir `develop` em staging e `main` em producao, SHA completo, arvore esperada e dry-run com exatamente a migration allowlisted.

- [x] **Step 4: Confirmar GREEN**

Repetir o comando da Step 2.

Expected: PASS.

- [x] **Step 5: Commit assinado**

```powershell
git add scripts/staging-rollout.mjs scripts/staging-rollout.test.ts scripts/production-rollout.mjs scripts/production-rollout.test.ts docs/vercel-cli.md docs/runbook-operacional.md docs/checklist-go-live.md
git commit -S -m "feat(ops): guard stock balance release rollout"
```

- [x] **Step 6: Endurecer o rollout apos code review**

Materializar `apply-release` diretamente dos objetos do commit no Git, executar
os gates no deployment imutavel e gerar atestacao SSH assinada. Exigir JSON +
`.sig`, rederivar a arvore em producao, tornar a limpeza do smoke resiliente a
respostas de rede perdidas e limitar a pagina antes do `range` do PostgREST.

### Task 8: Snapshot 2.4.1, gates locais e promocao controlada

**Files:**

- Modify: `package.json`
- Modify: `package-lock.json`
- Modify: `docs/checklist-go-live.md`
- Modify: `docs/superpowers/specs/2026-12-13-stock-balance-query-design.md`
- Modify: `docs/superpowers/plans/2026-12-13-stock-balance-query.md`

**Interfaces:**

- Produces: arvore `2.4.1` pronta para PR de feature e snapshot de release.

- [x] **Step 1: Alinhar versao e checklist**

Executar `npm.cmd version 2.4.1 --no-git-tag-version` e registrar no checklist a correcao, os gates e a regra de snapshot.

- [x] **Step 2: Executar verificacao local completa**

Run: `npm.cmd test`

Run: `npm.cmd run lint`

Run: `npm.cmd run type-check`

Run: `$env:NEXT_PUBLIC_SUPABASE_URL='http://127.0.0.1:54321'; $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY='ci-publishable-key'; npm.cmd run build`

Run: `npm.cmd run test:db`

Run: `npm.cmd run test:e2e:local-reset`

Expected: todos com exit 0.

- [x] **Step 3: Commit assinado da snapshot**

```powershell
git add package.json package-lock.json docs/checklist-go-live.md docs/superpowers/specs/2026-12-13-stock-balance-query-design.md docs/superpowers/plans/2026-12-13-stock-balance-query.md
git commit -S -m "chore(release): align Roberto Multimarcas version 2.4.1"
```

- [ ] **Step 4: PR de feature para `develop`**

Fazer push da branch, abrir PR, exigir Quality, Database contract e E2E Release Gate, resolver revisao sem bypass e fazer squash merge assinado somente com todos verdes.

- [ ] **Step 5: Staging antes de qualquer acao em `main`**

Registrar SHA e `develop^{tree}` integrados; aplicar `apply-release` em staging, deployar o SHA exato e verificar deployment. Executar `attest-release`, que roda auditoria com mais de 1.000 movimentos e smoke no deployment imutavel e gera JSON + `.sig` fora do repositorio. Se qualquer etapa falhar, parar.

- [ ] **Step 6: Criar snapshot de release a partir de `main`**

Criar `feature/promote-2.4.1-to-main` a partir de `origin/main`, carregar a arvore exata do `develop` aprovado, confirmar igualdade de `git rev-parse <ref>^{tree}` e criar commit assinado. Abrir PR para `main` e exigir todos os checks.

- [ ] **Step 7: Revalidar arvore pos-merge antes de producao**

Confirmar que `origin/main^{tree}` e igual ao hash de arvore aprovado em staging. Divergencia bloqueia migration e deploy.

- [ ] **Step 8: Backup, migration, deploy e smoke de producao**

Gerar/validar backup recente, executar `apply-release` com a atestacao de staging e confirmacoes literais, deployar o SHA exato de `main`, executar `ops:verify-production`, smoke somente leitura e `ops:verify-stock-balances -- --environment production`. Registrar apenas resultados agregados.

- [ ] **Step 9: Monitorar e publicar release**

Monitorar por 30 minutos. Somente depois criar tag assinada `v2.4.1` e GitHub Release. Nao remover backup nem alterar historico financeiro.
