# Saldos De Estoque Agregados E Release 2.4.1

## Intencao

Corrigir o incidente em que o PDV e a tela de estoque calculam saldos a partir
de uma consulta REST limitada a 1.000 movimentos. O banco de producao possui
1.099 movimentos; a leitura atual omite 99 ajustes iniciais e exibe 47 produtos
com saldo negativo inexistente.

O objetivo e tornar o saldo independente do tamanho do historico, preservar os
dados existentes e promover a correcao como `2.4.1` somente depois de a mesma
arvore ter sido integrada em `develop`, implantada e aprovada em staging.

## Metas

- Calcular o saldo autoritativo no PostgreSQL com `sum(quantity_change)` por
  produto.
- Fazer PDV, ajuste de estoque, edicao de produto e pre-validacao de venda
  consumirem o saldo agregado, sem reconstruir saldo a partir do historico.
- Paginar catalogo e saldos em lotes deterministas para que o limite REST de
  1.000 linhas tambem nao reapareca quando houver mais de 1.000 produtos.
- Paginar o historico de movimentos no servidor e manter erros de leitura
  explicitos.
- Registrar ajustes manuais e iniciais por RPC transacional, serializada por
  produto e incapaz de produzir saldo negativo sob concorrencia.
- Cobrir mais de 1.000 movimentos em testes de banco e aplicacao.
- Aplicar a migration por fluxos protegidos e allowlisted em staging e producao.
- Atualizar a versao e criar a snapshot rastreada `2.4.1` antes da release.

## Nao Metas

- Nao alterar, compensar ou regravar movimentos de estoque existentes.
- Nao aumentar `api.max_rows` como solucao.
- Nao criar tabela de saldo mutavel, trigger de sincronizacao ou cache de saldo.
- Nao reescrever migrations ja aplicadas.
- Nao promover para `main` antes da validacao do SHA integrado em `develop` no
  staging.

## Abordagens Consideradas

### Paginar e somar todo o historico na aplicacao

Corrige o limite atual, mas transfere um volume crescente, permite mudancas
entre paginas e mantem o saldo acoplado ao historico. Rejeitada.

### View agregada no PostgreSQL

Uma view `public.stock_balances`, com `security_invoker = true`, agrupa
`stock_movements` por `product_id`. A aplicacao recebe uma linha por produto e
o historico passa a ter consulta paginada separada. Escolhida por eliminar a
causa sem duplicar estado.

### Tabela de saldo mantida por triggers

Oferece leitura constante, mas duplica estado e cria risco de divergencia entre
saldo e movimentos. Rejeitada para o volume atual.

## Banco E Seguranca

Uma migration aditiva criara `public.stock_balances` com as colunas
`product_id` e `quantity_on_hand`. A view usara o chamador como contexto de
seguranca, revogara acesso de `PUBLIC`, `anon` e `authenticated` antes de
conceder apenas `select` a `authenticated`. As policies atuais de
`stock_movements` permanecem a fonte de autorizacao.

A mesma migration criara uma RPC de ajuste de estoque executada como invoker.
Ela exigira o usuario autenticado, deixara a policy de administrador validar a
escrita, adquirira advisory lock por produto, calculara o saldo integral e
inserira o movimento somente quando o resultado for nao negativo. Vendas e
cancelamentos continuam usando suas RPCs transacionais existentes.

A migration nao altera dados. Testes pgTAP comprovarao contrato, grants,
`security_invoker`, privilegios efetivos, ajuste concorrente seguro e saldo
correto com mais de 1.000 movimentos. O RPC transacional `finalize_sale_v5`
continuara como autoridade final contra venda sem saldo e concorrencia.

## Aplicacao

O repositorio de estoque passara a expor resultados explicitos para:

- listar saldos agregados;
- obter o saldo de um produto;
- listar uma pagina de movimentos, com total e filtro opcional de tipo;
- registrar um ajuste pela RPC transacional.

Nenhum erro sera convertido em array vazio ou saldo zero. PDV, edicao de
produto, ajustes e pre-validacao de venda exibirao falha de carregamento quando
o saldo nao puder ser confirmado. Um produto sem linha na view sera zero apenas
depois de uma resposta bem-sucedida que confirme essa ausencia. O ajuste
inicial usado no cadastro seguira o mesmo contrato.

Catalogo e saldos serao lidos em lotes de no maximo 1.000 linhas, com ordenacao
estavel e desempate por ID. A tela `/stock` recebera saldos e historico por
consultas distintas; o historico sera paginado no servidor por
`created_at DESC, id DESC`, retornara o total do filtro e voltara a primeira
pagina quando o filtro mudar.

## Rollout Protegido

Os scripts `staging-rollout` e `production-rollout` receberao uma fase
allowlisted para a nova migration. Cada fase criara bundle temporario, exigira
alvo/ref/arquivo exatos, executara dry-run, recusara migrations inesperadas e
confirmara a versao registrada depois da aplicacao. O checkout devera estar
limpo, seu `HEAD` devera ser o SHA autorizado e o bundle sera ligado a esse
conteudo antes de qualquer escrita remota. Para eliminar a janela entre a
verificacao e a copia, o bundle de release sera materializado diretamente dos
objetos do commit no Git.

A fase concreta sera `apply-release`, com `--source-ref`, `--commit-sha` e
`--tree-sha` obrigatorios. Ela aceitara exclusivamente
`20261213120000_create_stock_balances.sql`, verificara a versao registrada e
sera retomavel quando essa versao ja estiver aplicada. Em staging, o smoke
criara fixture com IDs exclusivos e comprovara sua remocao; em producao, o
smoke permanecera somente leitura. Depois de migration, deployment, verify,
auditoria acima de 1.000 movimentos e smoke no deployment imutavel em staging,
`attest-release` persistira esses resultados, projeto, SHA e arvore em
evidencia externa assinada por SSH. Producao exigira o JSON, seu `.sig` e a
chave confiavel versionada, alem de rederivar a arvore do commit atestado.

Sequencia obrigatoria:

1. branch `feature/fix-stock-balance-query` a partir de `develop`;
2. testes locais, commits assinados e PR para `develop`;
3. checks obrigatorios verdes e merge em `develop`;
4. versao `2.4.1` ja alinhada em `package.json`, `package-lock.json` e
   checklist;
5. migration aditiva, deploy e smoke do SHA integrado em staging;
6. auditoria de saldos em staging, inclusive cenario transacional revertido com
   mais de 1.000 movimentos, e smoke do runtime implantado;
7. somente entao preparar PR de release para `main`;
8. se o squash impedir ancestralidade direta, criar branch a partir de `main`
   com a arvore exata do `develop` aprovado e comprovar hashes de arvore iguais;
9. depois do merge, recomprovar que `main^{tree}` e igual a arvore aprovada em
   staging antes de migration ou deployment;
10. checks verdes, backup recente, migration aditiva, deployment do SHA exato
    de `main`, verificacao e smoke de producao;
11. em uma consulta consistente, confirmar zero divergencias entre a view e o
    agregado integral, registrar a contagem atual de movimentos sem exigir que
    ela continue em 1.099 e verificar zero saldo real negativo naquele instante;
12. monitorar por 30 minutos e somente depois criar tag assinada e GitHub
    Release `v2.4.1`.

Qualquer falha interrompe a promocao. Nenhum check sera ignorado e nenhum
deploy de producao ocorrera antes da aprovacao de staging.

## Snapshot E Versao

`2.4.1` e uma release patch. A snapshot significa a arvore rastreada exata do
`develop` aprovado em staging, incluindo codigo, migration, testes,
documentacao e versao. O hash da arvore da branch de release deve ser identico
ao hash da arvore aprovada, assim como o hash da arvore do commit final de
`main`; somente o commit/ancestralidade pode diferir para acomodar o historico
linear por squash.

## Criterios De Aceite

- Saldos independem da quantidade de movimentos.
- Mais de 1.000 movimentos nao omitem entradas antigas.
- Mais de 1.000 produtos nao truncam catalogo nem saldos.
- Produto sem movimento resulta em zero somente apos leitura confirmada.
- PDV e `/stock` mostram os mesmos saldos da view.
- Erros de leitura nao aparecem como saldo zero.
- Ajustes concorrentes nao conseguem criar saldo negativo.
- Migration e deploy sao aprovados primeiro em staging/develop.
- A snapshot `2.4.1` promovida para `main` tem a mesma arvore validada.
- Producao preserva todos os dados e termina com zero saldo real negativo.
