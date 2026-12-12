const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const test = require('node:test');
const { runInThisContext } = require('node:vm');
const ts = require('typescript');

function loadTypeScript(path, imports = {}) {
  const filename = resolve(__dirname, '..', path);
  const { outputText } = ts.transpileModule(readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true
    }
  });
  const module = { exports: {} };
  const requireImport = (name) => {
    assert.ok(Object.hasOwn(imports, name), 'Importação inesperada: ' + name);
    return imports[name];
  };
  const run = runInThisContext('(function (exports, require, module) {\n' + outputText + '\n})', { filename });
  run(module.exports, requireImport, module);
  return module.exports;
}

const financialRules = loadTypeScript('src/constants/financialRules.ts');
const reportAnalysis = loadTypeScript('src/services/reportAnalysisService.ts', {
  '../constants/financialRules': financialRules
});
const { categoryAnalysisService } = loadTypeScript('src/services/categoryAnalysisService.ts', {
  '../constants/financialRules': financialRules,
  './periodService': loadTypeScript('src/services/periodService.ts'),
  './financialEducationService': loadTypeScript('src/services/financialEducationService.ts', {
    '../constants/financialRules': financialRules
  })
});
const { MonthPanoramaCard } = loadTypeScript('src/screens/Dashboard.tsx', {
  '../components/feedback/Feedback': { FeedbackNotice: 'FeedbackNotice' },
  react: {
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } })
  },
  'react-native': {
    View: 'View',
    Text: 'Text',
    StyleSheet: { create: (styles) => Object.fromEntries(Object.keys(styles).map(name => [name, name])) }
  },
  '@expo/vector-icons': { MaterialCommunityIcons: 'Icon' },
  '@react-navigation/native': {},
  '../../firebaseConfig': {},
  '../database/transactionService': {},
  '../database/categoryService': {},
  '../database/goalService': {},
  '../services/economicIndicatorsService': {},
  '../services/periodService': {},
  '../services/reportAnalysisService': reportAnalysis,
  '../services/goalAnalysisService': {}
});

const referenceDate = new Date(2026, 11, 5, 12);
const period = {
  year: 2026,
  month: 12,
  periodMonth: '2026-12',
  startDate: new Date(2026, 11, 1),
  endDate: new Date(2026, 11, 31, 23, 59, 59, 999),
  label: 'Dezembro 2026',
  isCurrentMonth: true
};

const category = (name, limit) => ({
  name,
  monthly_limit: limit,
  monthly_limits: { [period.periodMonth]: Math.max(0, limit) },
  color: '#1B365D',
  icon: 'tag',
  type: 'outcome',
  is_active: true,
  is_default: false,
  user_id: 'fixture'
});

const transaction = (category, amount, type = 'outcome') => ({
  category,
  amount,
  type,
  description: category,
  date: referenceDate,
  period_month: period.periodMonth
});

const reportFor = (transactions, categories) =>
  reportAnalysis.reportAnalysisService.generateMonthlyReport(transactions, categories, period);

function findElement(element, predicate) {
  if (!element || typeof element !== 'object') return;
  if (predicate(element)) return element;

  for (const child of element.props.children) {
    const result = findElement(child, predicate);
    if (result) return result;
  }
}

function findByStyle(element, name) {
  const match = findElement(element, ({ props }) => [props.style].flat().includes(name));
  assert.ok(match, 'Estilo esperado: ' + name);
  return match;
}

const textAt = (card, style) => findByStyle(card, style).props.children.join('');
const metricAt = (card, label) => findElement(card, ({ props }) => props.label === label)?.props;
const fillAt = (card) => findByStyle(card, 'panoramaProgressFill').props.style[1];
const currency = (value) => value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

test('sem despesas usa o estado inicial mesmo com lançamentos padrão zerados', () => {
  const bills = [category('Moradia', 10000)];
  const emptyReport = reportFor([], []);
  const placeholderReport = reportFor([transaction('Moradia', 0)], bills);
  const incomeOnlyReport = reportFor([transaction('Receita', 2000, 'income')], bills);

  assert.equal(emptyReport.insightTitle, 'Sem movimentações no período');
  assert.equal(placeholderReport.insightTitle, 'Sem movimentações no período');
  assert.match(incomeOnlyReport.insightMessage, /Ainda não há despesas/);

  for (const report of [emptyReport, placeholderReport, incomeOnlyReport]) {
    const card = MonthPanoramaCard({ report });
    assert.equal(textAt(card, 'panoramaHeadline'), 'Mês pronto para começar');
    assert.equal(textAt(card, 'panoramaBadgeText'), 'Sem despesas');
    assert.equal(textAt(card, 'panoramaProgressPercent'), report.totalPlannedLimit > 0 ? '0%' : 'Sem limite');
    assert.deepEqual(fillAt(card), { width: '0%', backgroundColor: '#1B365D' });
  }
});

for (const limit of [0, -100]) {
  test('despesas com orçamento de ' + limit + ' mostram orçamento indefinido', () => {
    const report = reportFor([transaction('Educação', 100)], [category('Educação', limit)]);
    const card = MonthPanoramaCard({ report });

    assert.equal(report.topCategories[0].status, 'sem_limite');
    assert.match(report.insightMessage, /sem orçamento definido/);
    assert.equal(textAt(card, 'panoramaBadgeText'), 'Sem orçamento definido');
    assert.equal(textAt(card, 'panoramaProgressPercent'), 'Sem limite');
    assert.deepEqual(fillAt(card), { width: '0%', backgroundColor: '#1B365D' });
    assert.equal(metricAt(card, 'Restante').value, '—');
    assert.equal(metricAt(card, 'Acima'), undefined);
  });
}

const budgetBands = [
  { spent: 4999, usage: 49.99, shown: '50%', badge: 'Dentro do planejado', color: '#1E8449', feedback: /Menos da metade/ },
  { spent: 5000, usage: 50, shown: '50%', badge: 'Em acompanhamento', color: '#9A6B00', feedback: /pelo menos metade/ },
  { spent: 7499, usage: 74.99, shown: '75%', badge: 'Em acompanhamento', color: '#9A6B00', feedback: /pelo menos metade/ },
  { spent: 7500, usage: 75, shown: '75%', badge: 'Próximo do limite', color: '#B76300', feedback: /próximo de atingir/ },
  { spent: 9999, usage: 99.99, shown: '100%', badge: 'Próximo do limite', color: '#B76300', feedback: /próximo de atingir/ },
  { spent: 10000, usage: 100, shown: '100%', badge: 'No limite', color: '#B76300', feedback: /atingiram o limite/ },
  { spent: 10001, usage: 100.01, shown: '100%', badge: 'Orçamento excedido', color: '#C0392B', feedback: /ultrapassaram o orçamento/ }
];

for (const { spent, usage, shown, badge, color, feedback } of budgetBands) {
  test('uso global de ' + usage + '% tem badge, texto, métrica e cor coerentes', () => {
    const report = reportFor([transaction('Moradia', spent)], [category('Moradia', 10000)]);
    const card = MonthPanoramaCard({ report });
    const fill = fillAt(card);
    const badgeStyle = findByStyle(card, 'panoramaBadgeText').props.style[1];

    assert.equal(textAt(card, 'panoramaBadgeText'), badge);
    assert.equal(textAt(card, 'panoramaProgressPercent'), shown);
    assert.match(textAt(card, 'panoramaMessage'), feedback);
    assert.match(report.insightMessage, feedback);
    assert.ok(Math.abs(Number.parseFloat(fill.width) - Math.min(usage, 100)) < 1e-9);
    assert.equal(fill.backgroundColor, color);
    assert.equal(badgeStyle.color, color);
    assert.equal(metricAt(card, usage > 100 ? 'Acima' : 'Restante').value, currency(Math.abs(10000 - spent)));
  });
}

test('Educação excedida mantém o orçamento de R$ 5.900,00 em acompanhamento', () => {
  const categories = [
    category('Educação', 400),
    category('Moradia', 3000),
    category('Alimentação', 2500)
  ];
  const transactions = [
    transaction('Receita', 6700, 'income'),
    transaction('Educação', 420),
    transaction('Moradia', 1500),
    transaction('Alimentação', 1185)
  ];
  const report = reportFor(transactions, categories);
  const card = MonthPanoramaCard({ report });
  const analyzedCategories = categoryAnalysisService.analyzeCategories(categories, transactions, referenceDate);
  const education = analyzedCategories.find(item => item.name === 'Educação');

  assert.equal(report.totalIncome, 6700);
  assert.equal(report.totalOutcome, 3105);
  assert.equal(report.balance, 3595);
  assert.equal(report.totalPlannedLimit, 5900);
  assert.equal(report.totalRemainingLimit, 2795);
  assert.equal(report.topCategories.find(item => item.name === 'Educação').status, 'excedido');
  assert.equal(education.rawPercentageUsed, 105);
  assert.equal(financialRules.categoryStatusLabels[education.status], 'Excedido');
  assert.equal(textAt(card, 'panoramaBadgeText'), 'Em acompanhamento');
  assert.equal(textAt(card, 'panoramaHeadline'), 'Acompanhe os próximos gastos');
  assert.equal(textAt(card, 'panoramaProgressPercent'), '53%');
  assert.ok(Math.abs(Number.parseFloat(fillAt(card).width) - 52.6271186440678) < 1e-9);
  assert.equal(fillAt(card).backgroundColor, '#9A6B00');
  assert.equal(metricAt(card, 'Restante').value, currency(2795));
  assert.match(report.insightMessage, /Restam .* no orçamento do mês\. Uma categoria ultrapassou o próprio limite mensal\./);
});

test('o orçamento global pode ser excedido com categorias dentro dos seus limites', () => {
  const report = reportFor(
    [
      transaction('Receita', 12000, 'income'),
      transaction('Moradia', 4500),
      transaction('Outros', 5501)
    ],
    [category('Moradia', 10000), category('Outros', 0)]
  );
  const card = MonthPanoramaCard({ report });

  assert.equal(report.balanceStatus, 'positivo');
  assert.equal(report.topCategories.find(item => item.name === 'Moradia').status, 'controlado');
  assert.ok(report.topCategories.every(item => item.status !== 'excedido'));
  assert.match(report.insightMessage, /As despesas ultrapassaram o orçamento mensal planejado/);
  assert.doesNotMatch(report.insightMessage, /limite mensal individual|próprio limite/);
  assert.equal(textAt(card, 'panoramaBadgeText'), 'Orçamento excedido');
  assert.equal(metricAt(card, 'Acima').value, currency(1));
  assert.deepEqual(fillAt(card), { width: '100%', backgroundColor: '#C0392B' });
});

test('categoria no limite gera alerta próprio e mantém a classificação global independente', () => {
  const categories = [category('Educação', 0.30), category('Moradia', 1)];
  const transactions = [transaction('Educação', 0.10), transaction('Educação', 0.20)];
  const report = reportFor(transactions, categories);
  const analysis = categoryAnalysisService.analyzeCategories(categories, transactions, referenceDate);
  const summary = categoryAnalysisService.getSummary(analysis);

  assert.equal(summary.atLimitCount, 1);
  assert.equal(summary.nearLimitCount, 0);
  assert.equal(summary.exceededCount, 0);
  assert.equal(report.topCategories[0].status, 'no_limite');
  assert.match(report.insightMessage, /Uma categoria atingiu o próprio limite mensal/);
  assert.equal(textAt(MonthPanoramaCard({ report }), 'panoramaBadgeText'), 'Dentro do planejado');
});

test('valores monetários decimais preservam as fronteiras de 75% e 100%', () => {
  const near = reportFor([transaction('Moradia', 0.15)], [category('Moradia', 0.20)]);
  const atLimit = reportFor(
    [transaction('Moradia', 0.10), transaction('Moradia', 0.20)],
    [category('Moradia', 0.30)]
  );

  assert.equal(fillAt(MonthPanoramaCard({ report: near })).width, '75%');
  const card = MonthPanoramaCard({ report: atLimit });
  assert.equal(textAt(card, 'panoramaBadgeText'), 'No limite');
  assert.match(textAt(card, 'panoramaMessage'), /atingiram o limite/);
  assert.equal(metricAt(card, 'Restante').value, currency(0));
  assert.equal(metricAt(card, 'Acima'), undefined);
  assert.equal(reportAnalysis.getMonthlyBudgetUsage(100.0001, 100).status, 'excedido');
});

test('os serviços de categorias e relatórios mantêm as faixas individuais de 60%, 85% e 100%', () => {
  const expenses = [
    [5999, 10000, 'controlado'],
    [6000, 10000, 'atencao'],
    [8499, 10000, 'atencao'],
    [8500, 10000, 'proximo_limite'],
    [10000, 10000, 'no_limite'],
    [10001, 10000, 'excedido'],
    [1000, 0, 'sem_limite']
  ];

  for (const [spent, limit, status] of expenses) {
    const categories = [category('Educação', limit)];
    const transactions = [transaction('Educação', spent)];
    const [analysis] = categoryAnalysisService.analyzeCategories(categories, transactions, referenceDate);
    assert.equal(analysis.status, status);
    assert.equal(reportFor(transactions, categories).topCategories[0].status, status);
  }
});

test('Dashboard sinaliza histórico incompleto e omite o percentual global parcial', () => {
  const legacy = { ...category('Lazer', 500), monthly_limits: undefined, is_active: false };
  const report = reportFor([transaction('Moradia', 700)], [category('Moradia', 1000), legacy]);
  const card = MonthPanoramaCard({ report });

  assert.equal(report.budgetHistoryUnavailable, true);
  assert.equal(report.topCategories[0].percentageOfLimit, 70);
  assert.equal(textAt(card, 'panoramaBadgeText'), 'Orçamento indisponível');
  assert.equal(textAt(card, 'panoramaProgressPercent'), 'Indisponível');
  assert.equal(textAt(card, 'panoramaMessage'), report.insightMessage);
  assert.equal(metricAt(card, 'Planejado').value, 'Indisponível');
  assert.equal(metricAt(card, 'Restante').value, '—');
});
