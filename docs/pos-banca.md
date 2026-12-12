# Homologação pós-banca do FinanceIQ

## Integridade financeira

- **Categorias.** O arquivamento retira a categoria das opções de novos lançamentos. Os registros anteriores preservam o vínculo e os dados de apresentação. O fallback por nome exige um único candidato compatível.
- **Limites por competência.** A categoria guarda o histórico mensal em `monthly_limits`. Cada competência usa o limite vigente, inclusive zero. Quando não há histórico comprovado, o orçamento global fica indisponível e o relatório mantém os totais financeiros. O ranking exibe até cinco categorias, com as demais incluídas nos totais.
- **Orçamento.** A comparação usa a diferença monetária em centavos. A igualdade com limite positivo é **No limite**. Abaixo dela valem as faixas anteriores, e qualquer excesso é **Excedido**. O estado global depende da soma das despesas e dos limites vigentes. Uma categoria no limite gera indicação própria no relatório, sem mudar o status global.
- **Datas.** A lista de Lançamentos prefere `original_date` válida e, na falta dela, usa `date`. Uma data ISO sem horário mantém o dia civil. Timestamps são lidos no fuso local com a mesma interpretação usada pelos serviços. A competência persistida continua determinando a classificação mensal. Quando falta uma data concreta, a lista omite o dia. A importação fiscal mantém a data escolhida no formulário, e o cadastro mostra a confirmação apenas após a gravação.

## Segurança do Firestore

O [arquivo de regras](../firestore.rules) usa negação por padrão. O perfil é protegido pelo UID no caminho, e as demais coleções pelo `user_id` do documento. Criação e atualização validam a propriedade. Vínculos novos exigem uma categoria ativa da mesma conta e de tipo compatível. Lançamentos legados sem vínculo explícito continuam legíveis se tiverem proprietário válido.

As regras foram publicadas no Firebase de testes e o conteúdo ativo foi conferido no Console. A homologação no Android confirmou o isolamento entre contas. Documentos sem proprietário válido permanecem inacessíveis pelo aplicativo.

A [suíte de autorização](../tests/firestore-rules/authorization.test.cjs) roda contra o emulador oficial, com um projeto `demo-*` local. O [script de preparação](../tests/firestore-rules/run.ps1) usa um ambiente externo ao aplicativo e à API. Para reutilizar um ambiente já preparado, copie apenas as versões atuais de `firestore.rules` e `authorization.test.cjs` para lá, aponte `FINANCEIQ_REPO` para a raiz do projeto e mantenha o cache de emuladores existente. Execute na pasta isolada:

```powershell
node ./node_modules/firebase-tools/lib/bin/firebase.js emulators:exec --only firestore --project demo-financeiq-rules --config firebase.json 'node --test authorization.test.cjs'
```

## Resultados automatizados

A suíte final teve 546 testes funcionais aprovados. A última execução dos testes de autorização no emulador oficial teve 15 aprovações. As verificações TypeScript do aplicativo e da API e `git diff --check` passaram. O hash das regras corresponde ao da versão publicada e homologada.

## Validação das melhorias no Android

O responsável homologou no Android a classificação **No limite**, a exibição da data efetiva nos cenários aplicáveis e a padronização do feedback nos cenários manuais realizados. A homologação abrangeu também as correções pós-banca de arquivamento com preservação histórica e de limites por competência.

O cancelamento do novo diálogo de arquivamento e a acessibilidade com TalkBack ficaram sem confirmação manual.

## Feedback compartilhado

Sucessos e informações breves usam um snackbar inferior, acima das abas quando presentes. O snackbar reserva espaço no layout, aguarda o teclado fechar e aceita dispensa manual. Com leitor de tela ativo, a mensagem fica disponível para dispensa. Confirmações e erros críticos exigem uma ação explícita. Validações ficam junto aos campos, e avisos de histórico incompleto e análise fiscal permanecem no contexto. Câmera, permissões e seletores continuam usando as interfaces do sistema.
