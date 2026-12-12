const assert = require('node:assert/strict');
const test = require('node:test');
const { loadTypeScript } = require('./helpers/receiptTestRuntime.cjs');
const { category, expense, financialHistoryRuntime, financialRules, periods } = require('./helpers/financialHistoryRuntime.cjs');

const { createCategoryResolver } = financialRules;
const { categoryAnalysisService } = loadTypeScript('src/services/categoryAnalysisService.ts', {
  '../constants/financialRules': financialRules,
  './periodService': periods,
  './financialEducationService': loadTypeScript('src/services/financialEducationService.ts', {
    '../constants/financialRules': financialRules
  })
}, { Date });

test('arquivamento preserva a despesa e retira sua categoria das opções, inclusive a partir de um formulário desatualizado', async () => {
  const { categoryService, transactionService, categories, transactions, setDate } = financialHistoryRuntime({ food: category() });
  const id = await transactionService.add('ana', expense({ category_id: 'food' }));
  const record = transactions.get(id);
  assert.equal(record.category, 'Alimentação');
  assert.equal(record.category_id, 'food');
  assert.deepEqual({ ...record.category_snapshot }, { color: '#226633', icon: 'food' });

  setDate(2026, 2);
  await categoryService.remove('ana', 'food');
  await categoryService.remove('ana', 'food');
  assert.equal(categories.get('food').is_active, false);
  assert.equal(categories.get('food').archived_period_month, '2026-02');
  assert.equal(transactions.get(id), record);
  assert.ok(!(await categoryService.listAll('ana')).some(category => category.id === 'food'));
  assert.ok((await categoryService.listForPeriod('ana', '2026-01')).some(category => category.id === 'food'));
  await assert.rejects(transactionService.add('ana', expense({ category_id: 'food' })), /categoria válida e ativa/);

  await transactionService.update(id, { amount: 275, category: record.category });
  assert.equal(transactions.get(id).amount, 275);
  assert.equal(transactions.get(id).category_snapshot, record.category_snapshot);
  assert.equal(transactions.get(id).category_id, 'food');
});

test('categoria sem uso também é arquivada e uma homônima recebe outro ID', async () => {
  const { categoryService, transactionService, categories, transactions } = financialHistoryRuntime({ unused: category() });
  await assert.rejects(categoryService.add('ana', category({ name: ' alimentação ' })), /Já existe/);
  await categoryService.deactivate('ana', 'unused');
  const id = await categoryService.add('ana', category({ color: '#AA8833' }));
  assert.notEqual(id, 'unused');
  const transactionId = await transactionService.add('ana', expense({ category_id: id }));
  assert.equal(transactions.get(transactionId).category_id, id);
  assert.equal(transactions.get(transactionId).category_snapshot.color, '#AA8833');
  assert.equal(categories.get('unused').color, '#226633');
  assert.equal(categories.get('unused').is_active, false);
});

test('renomear e reutilizar um nome mantém a associação antiga quando a data prova a ordem', async () => {
  const legacy = expense({ created_at: { seconds: new Date(2026, 0, 10).getTime() / 1000 } });
  const { categoryService, transactionService, transactions, setDate } = financialHistoryRuntime({ original: category() }, { legacy });
  const linkedId = await transactionService.add('ana', expense({ category_id: 'original' }));
  setDate(2026, 2);
  await categoryService.update('ana', 'original', { name: 'Mercado', color: '#DC2233' });
  const replacement = await categoryService.add('ana', category({ color: '#AA8833' }));
  const stored = await categoryService.listForPeriod('ana', '2026-01');
  const resolve = createCategoryResolver(stored);
  assert.equal(resolve(legacy).id, 'original');
  assert.equal(resolve(transactions.get(linkedId)).id, 'original');
  assert.equal(transactions.get(linkedId).category, 'Alimentação');
  assert.equal(transactions.get(linkedId).category_snapshot.color, '#226633');
  assert.notEqual(replacement, 'original');
});

test('nomes ambíguos e IDs inválidos não vinculam registros à categoria errada', () => {
  const rows = [
    category({ id: 'first', is_active: false }),
    category({ id: 'similar', name: 'Alimentacao' }),
    category({ id: 'other-user', user_id: 'bia' })
  ];
  const resolve = createCategoryResolver(rows);
  assert.equal(resolve(expense()), undefined);
  assert.equal(resolve(expense({ category_id: null })), undefined);
  assert.equal(resolve(expense({ category_id: 'missing' })), undefined);
  assert.equal(resolve(expense({ category_id: 'other-user' })), undefined);
  assert.equal(resolve(expense({ category_id: 'first' })).id, 'first');
  assert.equal(resolve(expense({ category_id: 'similar' })).id, 'similar');
  assert.equal(resolve(expense({ user_id: 'bia' })).id, 'other-user');
  const [active] = categoryAnalysisService.analyzeCategories(rows.slice(0, 2), [
    expense(), expense({ category_id: 'first' }), expense({ category_id: 'similar', amount: 100 }),
    expense({ category_id: 'similar', amount: 900, period_month: '2026-02' })
  ], new Date(2026, 0, 15));
  assert.equal(active.spent, 100);
});

test('serviços isolam usuários e protegem categorias padrão, inclusive em inicializações simultâneas', async () => {
  const { categoryService, transactionService, categories, transactions } = financialHistoryRuntime({
    foreign: category({ user_id: 'bia' }),
    legacy: category({ name: 'Personalizada', is_active: undefined })
  });
  const [first, second] = await Promise.all([categoryService.listAll('ana'), categoryService.listAll('ana')]);
  const defaults = Array.from(categories.values()).filter(row => row.user_id === 'ana' && row.is_default);
  assert.equal(defaults.length, 9);
  assert.equal(first.length, second.length);
  assert.ok(first.some(row => row.id === 'legacy' && row.is_active));
  const native = first.find(row => row.is_default && row.name === 'Alimentação');
  await assert.rejects(categoryService.remove('ana', native.id), /padrão/);
  await assert.rejects(categoryService.remove('ana', 'foreign'), /não encontrada/);
  await assert.rejects(categoryService.updateMonthlyLimit('ana', 'foreign', 230), /não encontrada/);
  await assert.rejects(transactionService.add('ana', expense({ category_id: 'foreign' })), /categoria válida e ativa/);
  assert.ok((await categoryService.listForPeriod('ana', '2025-12')).every(row => row.user_id === 'ana'));

  await Promise.all([
    transactionService.createDefaultTransactions('ana', '2026-01'),
    transactionService.createDefaultTransactions('ana', '2026-01')
  ]);
  await transactionService.importFromOpenFinance('ana', [{
    externalId: 'bank-1', description: 'Mercado', category: 'Alimentação', amount: 65, date: '2025-12-20', type: 'outcome'
  }]);
  const alimentacao = Array.from(transactions.values()).filter(row => row.category === 'Alimentação');
  assert.equal(transactions.size, 5);
  assert.equal(alimentacao.length, 2);
  assert.ok(alimentacao.every(row => row.user_id === 'ana' && row.category_id === native.id));
  assert.equal(alimentacao.find(row => row.external_id).period_month, '2025-12');
  assert.equal(categories.get('foreign').monthly_limit, 500);
});
