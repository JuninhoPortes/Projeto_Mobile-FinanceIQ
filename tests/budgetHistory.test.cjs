const assert = require('node:assert/strict');
const test = require('node:test');
const { loadTypeScript } = require('./helpers/receiptTestRuntime.cjs');
const { category, expense, financialHistoryRuntime, financialRules, periods } = require('./helpers/financialHistoryRuntime.cjs');

const reportAnalysis = loadTypeScript('src/services/reportAnalysisService.ts', {
  '../constants/financialRules': financialRules
});
const { reportAnalysisService } = reportAnalysis;
const { categoryAnalysisService } = loadTypeScript('src/services/categoryAnalysisService.ts', {
  '../constants/financialRules': financialRules,
  './periodService': periods,
  './financialEducationService': loadTypeScript('src/services/financialEducationService.ts', {
    '../constants/financialRules': financialRules
  })
}, { Date });

function reportFor(month, transactions, categories, isCurrentMonth = false) {
  const period = periods.periodService.getMonthPeriodFromDate(new Date(2026, month - 1, 1));
  return reportAnalysisService.generateMonthlyReport(transactions, categories, { ...period, isCurrentMonth });
}

const centCases = [
  ['igualdade exata', [0.30], 0.30, 0, 'no_limite', 'equilibrado'],
  ['um centavo acima', [0.31], 0.30, -0.01, 'excedido', 'excesso'],
  ['um centavo abaixo', [0.29], 0.30, 0.01, 'proximo_limite', 'economia'],
  ['limite zero', [0.30], 0, -0.30, 'sem_limite', 'sem_limite'],
  ['soma de R$ 0,10 e R$ 0,20', [0.10, 0.20], 0.30, 0, 'no_limite', 'equilibrado'],
  ['mil despesas de R$ 0,10', Array(1000).fill(0.10), 100, 0, 'no_limite', 'equilibrado']
];

for (const [name, amounts, limit, remaining, status, behavior] of centCases) {
  test(`orçamento individual em centavos: ${name}`, () => {
    const categories = [category({ id: 'food', monthly_limits: { '2026-01': limit } })];
    const transactions = amounts.map(amount => expense({ category_id: 'food', amount }));
    const [analysis] = categoryAnalysisService.analyzeCategories(categories, transactions, new Date(2026, 0, 15));
    const report = reportFor(1, transactions, categories);
    const [item] = report.topCategories;

    assert.equal(analysis.status, status);
    assert.equal(item.status, status);
    assert.equal(analysis.remaining, remaining);
    assert.equal(item.remaining, limit > 0 ? remaining : null);
    assert.equal(report.totalRemainingLimit, remaining);
    assert.equal(analysis.limitReached, limit > 0 && remaining <= 0);
    assert.equal(analysis.limitExceeded, limit > 0 && remaining < 0);
    assert.equal(analysis.hasSavings, limit > 0 && remaining > 0);
    assert.equal(item.percentageOfLimit, analysis.rawPercentageUsed);
    assert.equal(analysis.educationInsight.behavior, behavior);

    if (remaining === 0) {
      assert.equal(item.percentageOfLimit, 100);
      assert.match(analysis.insight, /atingiu exatamente/);
      assert.doesNotMatch(report.insightMessage, /ultrapassou/);
    } else {
      assert.doesNotMatch(analysis.insight, /atingiu exatamente/);
    }
  });
}

test('limites registrados produzem 90% em janeiro e 70% em fevereiro após a alteração', async () => {
  const { categoryService, transactionService, transactions, categories, setDate } = financialHistoryRuntime();
  const id = await categoryService.add('ana', category());
  await transactionService.add('ana', expense({ category_id: id, amount: 450 }));
  setDate(2026, 2);
  await categoryService.updateMonthlyLimit('ana', id, 1000);
  await transactionService.add('ana', expense({ category_id: id, amount: 700, period_month: '2026-02' }), new Date(2026, 1, 10));

  const movements = Array.from(transactions.values());
  const january = reportFor(1, movements, await categoryService.listForPeriod('ana', '2026-01'));
  const february = reportFor(2, movements, [{ ...categories.get(id), id }]);
  assert.deepEqual([january.totalPlannedLimit, january.totalOutcome, january.topCategories[0].percentageOfLimit], [500, 450, 90]);
  assert.deepEqual([february.totalPlannedLimit, february.totalOutcome, february.topCategories[0].percentageOfLimit], [1000, 700, 70]);
  assert.equal(january.topCategories[0].status, 'proximo_limite');
  assert.equal(february.topCategories[0].status, 'atencao');
  assert.equal(january.budgetHistoryUnavailable, false);
  assert.equal(february.budgetHistoryUnavailable, false);
  const [alertCategory] = categoryAnalysisService.analyzeCategories([{ ...categories.get(id), id }], movements, new Date(2026, 1, 15));
  assert.equal(alertCategory.rawPercentageUsed, 70);
  assert.equal(alertCategory.status, february.topCategories[0].status);
});

test('o último valor do mês vale para a competência inteira e segue até outro limite, inclusive zero', async () => {
  const { categoryService, categories, setDate } = financialHistoryRuntime();
  const id = await categoryService.add('ana', category({ monthly_limit: 0 }));
  await categoryService.updateMonthlyLimit('ana', id, 500);
  setDate(2026, 1, 25);
  await categoryService.updateMonthlyLimit('ana', id, 750);
  setDate(2026, 3);
  await categoryService.updateMonthlyLimit('ana', id, 0);
  const stored = { ...categories.get(id), id };
  assert.deepEqual({ ...stored.monthly_limits }, { '2026-01': 750, '2026-03': 0 });
  assert.equal(reportFor(1, [], [stored]).totalPlannedLimit, 750);
  assert.equal(reportFor(2, [], [stored]).totalPlannedLimit, 750);
  const march = reportFor(3, [expense({ category_id: id, period_month: '2026-03' })], [stored]);
  assert.equal(march.topCategories[0].limit, 0);
  assert.equal(march.topCategories[0].status, 'sem_limite');
  assert.equal(march.topCategories[0].remaining, null);
  assert.equal(march.budgetHistoryUnavailable, false);
  setDate(2026, 2); // Uma gravação com relógio atrasado não atravessa competência já registrada.
  await assert.rejects(categoryService.updateMonthlyLimit('ana', id, 900), /competência mudou/);
  assert.deepEqual({ ...categories.get(id).monthly_limits }, { '2026-01': 750, '2026-03': 0 });
});

test('a leitura corrente registra referência legada uma vez e a consulta anterior não grava nem presume limites', async () => {
  const { categoryService, categories, setDate } = financialHistoryRuntime({ food: category() });
  setDate(2026, 2);
  const legacyExpense = expense({ amount: 450 });
  const januaryBefore = reportFor(1, [legacyExpense], await categoryService.listForPeriod('ana', '2026-01'));
  assert.equal(categories.get('food').monthly_limits, undefined);
  assert.equal(categories.size, 1);
  assert.equal(januaryBefore.budgetHistoryUnavailable, true);
  assert.equal(januaryBefore.totalOutcome, 450);
  assert.equal(januaryBefore.topCategories[0].limit, null);
  assert.match(januaryBefore.insightTitle, /Histórico de limites incompleto/);

  await Promise.all([
    categoryService.listForPeriod('ana', '2026-02'),
    categoryService.listForPeriod('ana', '2026-02')
  ]);
  assert.deepEqual({ ...categories.get('food').monthly_limits }, { '2026-02': 500 });
  setDate(2026, 3);
  await categoryService.updateMonthlyLimit('ana', 'food', 1000);
  const januaryAfter = reportFor(1, [legacyExpense], await categoryService.listForPeriod('ana', '2026-01'));
  assert.equal(januaryAfter.budgetHistoryUnavailable, true);
  assert.equal(januaryAfter.topCategories[0].limit, null);
  const february = reportFor(2, [expense({ period_month: '2026-02', amount: 450 })], [{ ...categories.get('food'), id: 'food' }]);
  assert.equal(february.topCategories[0].percentageOfLimit, 90);
});

test('arquivamento mantém o limite até o mês do evento e homônimas não consolidam o mesmo orçamento', async () => {
  const { categoryService, categories, setDate } = financialHistoryRuntime();
  const oldId = await categoryService.add('ana', category());
  await categoryService.remove('ana', oldId);
  const newId = await categoryService.add('ana', category({ monthly_limit: 1000 }));
  const stored = () => Array.from(categories, ([id, data]) => ({ ...data, id }));
  const january = reportFor(1, [
    expense({ category_id: oldId, category_snapshot: { icon: 'food', color: '#226633' } }),
    expense({ category_id: newId, amount: 700 })
  ], stored());
  assert.deepEqual(Array.from(january.topCategories, row => row.limit), [1000, 500]);
  assert.equal(january.topCategories[0].name, january.topCategories[1].name);
  assert.notEqual(january.topCategories[0].key, january.topCategories[1].key);
  assert.equal(january.topCategories[1].color, '#226633');
  assert.equal(january.totalPlannedLimit, 1500);
  setDate(2026, 2);
  assert.equal(reportFor(2, [], stored()).totalPlannedLimit, 1000);
});

function capturePdf() {
  let html;
  const { reportPdfService } = loadTypeScript('src/services/reportPdfService.ts', {
    './reportAnalysisService': reportAnalysis,
    'react-native': { Platform: { OS: 'ios' } },
    'expo-print': { printToFileAsync: async options => { html = options.html; return { base64: 'fixture' }; } },
    'expo-file-system/legacy': {
      documentDirectory: 'mock://', getInfoAsync: async () => ({ exists: true }),
      writeAsStringAsync: async () => {}, EncodingType: { Base64: 'base64' }
    }
  });
  return { exportReport: reportPdfService.exportMonthlyReport, getHtml: () => html };
}

test('PDF usa No limite para a categoria e para o orçamento global somente na igualdade', async () => {
  const pdf = capturePdf();
  const food = category({ id: 'food', monthly_limits: { '2026-01': 0.30 } });
  const equal = [0.10, 0.20].map(amount => expense({ category_id: 'food', amount }));
  await pdf.exportReport(reportFor(1, equal, [food]));
  assert.match(pdf.getHtml(), /<span class="status-pill status-no_limite">\s*No limite/);
  assert.match(pdf.getHtml(), /<small class="status-pill status-no_limite">No limite<\/small>/);

  for (const [amount, status] of [[0.29, 'proximo_limite'], [0.31, 'excedido']]) {
    await pdf.exportReport(reportFor(1, [expense({ category_id: 'food', amount })], [food]));
    assert.ok(pdf.getHtml().includes(`class="status-pill status-${status}"`));
    assert.doesNotMatch(pdf.getHtml(), /class="status-pill status-no_limite"/);
  }
});

test('exportação recebe a competência correta, mantém valores comprovados e sinaliza lacunas', async () => {
  const pdf = capturePdf();
  const food = category({ id: 'food', monthly_limit: 1000, monthly_limits: { '2026-01': 500, '2026-02': 1000 } });
  const movements = [expense({ category_id: 'food', amount: 450 })];
  const { saved, fileName } = await pdf.exportReport(reportFor(1, movements, [food]));
  assert.ok(saved);
  assert.match(fileName, /Janeiro-2026/);
  assert.match(pdf.getHtml(), /90,0%/);
  assert.match(pdf.getHtml(), /R\$\s+500,00/);
  assert.doesNotMatch(pdf.getHtml(), /R\$\s+1\.000,00/);

  const legacy = category({ id: 'legacy', name: 'Lazer', monthly_limit: 819 });
  movements.push(expense({ category: 'Lazer', category_id: 'legacy', amount: 100 }));
  const report = reportFor(1, movements, [food, legacy]);
  assert.equal(report.budgetHistoryUnavailable, true);
  assert.equal(report.balance, -550);
  await pdf.exportReport(report);
  assert.match(pdf.getHtml(), /Planejado nas categorias<\/span>\s*<strong>Indisponível/);
  assert.match(pdf.getHtml(), /Limite sem histórico/);
  assert.match(pdf.getHtml(), /90,0%/);
  assert.doesNotMatch(pdf.getHtml(), /R\$\s+819,00/);
});

test('categoria legada desativada sem data mantém a mesma indicação antes e depois do fechamento', async () => {
  const { categories, categoryService, setDate } = financialHistoryRuntime({
    food: category({ monthly_limits: { '2026-02': 1000 } }),
    archived: category({ name: 'Lazer', is_active: false, monthly_limit: 819 })
  });
  const archived = categories.get('archived');
  const movements = [expense({ category_id: 'food', amount: 700, period_month: '2026-02' })];
  const pdf = capturePdf();

  for (const [current, clockMonth] of [[true, 2], [false, 3]]) {
    setDate(2026, clockMonth);
    const stored = await categoryService.listForPeriod('ana', '2026-02');
    const report = reportFor(2, movements, stored, current);
    assert.equal(report.budgetHistoryUnavailable, true);
    assert.equal(report.topCategories[0].limit, 1000);
    assert.equal(report.topCategories[0].percentageOfLimit, 70);
    assert.equal(report.insightTitle, 'Histórico de limites incompleto');
    await pdf.exportReport(report);
    assert.match(pdf.getHtml(), /Planejado nas categorias<\/span>\s*<strong>Indisponível/);
    assert.match(pdf.getHtml(), /70,0%/);
    assert.doesNotMatch(pdf.getHtml(), /R\$\s+819,00/);
  }

  assert.equal(categories.get('archived'), archived);
  assert.equal(archived.archived_period_month, undefined);
});

test('carimbo legado comprova exclusão somente após seu mês e preserva limites já registrados', () => {
  const legacy = category({ id: 'legacy', name: 'Lazer', is_active: false, monthly_limit: 999,
    monthly_limits: { '2026-01': 200, '2026-03': 300 }, updated_at: { seconds: new Date(2026, 3, 15).getTime() / 1000 } });
  const food = category({ id: 'food', monthly_limits: { '2026-01': 500 } });

  for (const [month, expected] of [[1, 200], [2, 200], [3, 300], [4, null], [5, 0]]) {
    const movements = [expense({ category_id: 'legacy', category: 'Lazer', period_month: `2026-0${month}` })];
    const open = reportFor(month, movements, [food, legacy], true);
    const closed = reportFor(month, movements, [food, legacy]);
    for (const report of [open, closed]) {
      assert.equal(report.topCategories[0].limit, expected);
      assert.equal(report.budgetHistoryUnavailable, expected === null);
      assert.equal(report.totalPlannedLimit, 500 + (expected ?? 0));
    }
  }
});

test('categoria legada ativa só oferece limite após o registro da referência na competência corrente', async () => {
  const { categoryService, categories, setDate } = financialHistoryRuntime({ food: category({ monthly_limit: 500 }) });
  const movements = [expense({ category_id: 'food', amount: 450 })];
  const before = [{ ...categories.get('food'), id: 'food' }];
  for (const current of [true, false]) {
    const report = reportFor(1, movements, before, current);
    assert.equal(report.budgetHistoryUnavailable, true);
    assert.equal(report.topCategories[0].limit, null);
  }

  const current = reportFor(1, movements, await categoryService.listForPeriod('ana', '2026-01'), true);
  setDate(2026, 2);
  const historical = reportFor(1, movements, await categoryService.listForPeriod('ana', '2026-01'));
  for (const report of [current, historical]) {
    assert.equal(report.budgetHistoryUnavailable, false);
    assert.equal(report.topCategories[0].limit, 500);
    assert.equal(report.topCategories[0].percentageOfLimit, 90);
  }
});

test('despesa legada sem vínculo comprovado sinaliza limite desconhecido no mês corrente e no fechado', () => {
  const food = category({ id: 'food', monthly_limits: { '2026-01': 500 } });
  const movements = [expense({ category_id: 'food', amount: 100 }), expense({ category: 'Categoria antiga' })];
  for (const current of [true, false]) {
    const report = reportFor(1, movements, [food], current);
    assert.equal(report.budgetHistoryUnavailable, true);
    assert.equal(report.topCategories.find(row => row.name === 'Categoria antiga').limit, null);
    assert.equal(report.topCategories.find(row => row.name === 'Alimentação').limit, 500);
  }
});
