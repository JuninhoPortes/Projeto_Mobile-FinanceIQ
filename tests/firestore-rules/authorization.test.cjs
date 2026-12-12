const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { join } = require('node:path');
const { after, before, beforeEach, test } = require('node:test');
const { compileFunction } = require('node:vm');
const { assertFails, assertSucceeds, initializeTestEnvironment } = require('@firebase/rules-unit-testing');
const firestore = require('firebase/firestore');
const {
  collection, doc, getDocFromServer, getDocsFromServer, setDoc, updateDoc, deleteDoc,
  query, where, orderBy, writeBatch, Timestamp, deleteField, setLogLevel
} = firestore;

const projectId = 'demo-financeiq-rules';
const host = '127.0.0.1';
const port = 8180;
const repo = process.env.FINANCEIQ_REPO;
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, `${host}:${port}`, 'Execute no emulador local configurado.');
assert.ok(repo, 'Informe o caminho do repositório com FINANCEIQ_REPO.');
setLogLevel('silent');
const ts = createRequire(join(repo, 'package.json'))('typescript');

function loadTypeScript(relativePath, dependencies = {}) {
  const filename = join(repo, relativePath);
  const source = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText;
  const exports = {};
  compileFunction(source, ['exports', 'require'], { filename })(exports, name => {
    assert.ok(Object.hasOwn(dependencies, name), `Dependência inesperada em ${relativePath}: ${name}`);
    return dependencies[name];
  });
  return exports;
}

const owner = 'synthetic-owner';
const other = 'synthetic-other';
const period = '2026-12';
const profile = { risk_profile: 'Moderado' };
const newCategory = { name: 'Competência', type: 'outcome', color: '#123456', icon: 'tag', monthly_limit: 100 };
const category = (ownerId = owner, overrides = {}) => ({
  ...newCategory, user_id: ownerId, is_active: true, is_default: false, monthly_limits: { [period]: 100 },
  created_period_month: period, ...overrides
});
const transaction = (ownerId = owner, overrides = {}) => ({
  user_id: ownerId, amount: 30, type: 'outcome', description: 'Despesa de teste',
  category: 'Competência', category_id: 'owned-category', category_snapshot: { color: '#123456', icon: 'tag' },
  source: 'manual', is_fixed: false, period_month: period, date: Timestamp.fromDate(new Date(2026, 11, 12)),
  ...overrides
});
const consent = (ownerId = owner) => ({ user_id: ownerId, bank_id: 'nubank', connected: true });
const ownedQuery = (db, name, ownerId = owner, ...filters) =>
  query(collection(db, name), where('user_id', '==', ownerId), ...filters);

let environment;
let client;
let outsider;
let guest;

before(async () => {
  environment = await initializeTestEnvironment({
    projectId, firestore: { host, port, rules: readFileSync(join(__dirname, 'firestore.rules'), 'utf8') }
  });
  client = environment.authenticatedContext(owner).firestore();
  outsider = environment.authenticatedContext(other).firestore();
  guest = environment.unauthenticatedContext().firestore();
});
beforeEach(async () => { await environment.clearFirestore(); });
after(async () => { await environment?.cleanup(); });

async function seed(documents) {
  await environment.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await Promise.all(documents.map(([path, data]) => setDoc(doc(db, path), data)));
  });
}

function services(db, currentMonth = () => period) {
  const periods = loadTypeScript('src/services/periodService.ts');
  const periodService = { ...periods.periodService,
    getCurrentPeriodMonth: currentMonth };
  const dependencies = {
    'firebase/firestore': firestore, '../../firebaseConfig': { db },
    '../constants/financialRules': loadTypeScript('src/constants/financialRules.ts'),
    '../services/periodService': { ...periods, periodService }
  };
  const categories = loadTypeScript('src/database/categoryService.ts', {
    ...dependencies, '../constants/defaultCategories': loadTypeScript('src/constants/defaultCategories.ts')
  });
  return {
    categories: categories.categoryService,
    transactions: loadTypeScript('src/database/transactionService.ts', {
      ...dependencies, './categoryService': categories
    }).transactionService,
    profile: loadTypeScript('src/database/userProfileService.ts', dependencies).userProfileService,
    goals: loadTypeScript('src/database/goalService.ts', dependencies).goalService,
    consents: loadTypeScript('src/database/openFinanceConsentService.ts', dependencies).openFinanceConsentService
  };
}

test('perfil com leitura individual, cadastro e edição somente no próprio caminho', async () => {
  const ref = doc(client, 'users', owner);
  const service = services(client).profile;
  assert.equal(await assertSucceeds(service.getProfile(owner)), null);
  await assertSucceeds(service.saveProfile(owner, profile));
  await assertSucceeds(service.saveProfile(owner, { risk_profile: 'Conservador' }));
  assert.equal((await getDocFromServer(ref)).data().risk_profile, 'Conservador');
  await assertFails(updateDoc(ref, { user_id: other }));
  await assertFails(deleteDoc(ref));
  await assertFails(getDocsFromServer(collection(client, 'users')));
  for (const db of [outsider, guest]) {
    const foreign = doc(db, 'users', owner);
    await assertFails(getDocFromServer(foreign));
    await assertFails(setDoc(foreign, profile, { merge: true }));
    await assertFails(deleteDoc(foreign));
  }
});

const collections = [
  { name: 'categories', id: 'owned-category', fixture: () => category(), patch: { icon: 'food' }, removable: false },
  { name: 'transactions', id: 'owned-transaction', fixture: () => transaction(), patch: { amount: 31 }, removable: true },
  { name: 'goals', id: 'owned-goal', fixture: () => ({ user_id: owner, title: 'Meta' }), patch: { title: 'Nova meta' }, removable: true },
  { name: 'open_finance_consents', id: `${owner}_nubank`, fixture: () => consent(), patch: { connected: false }, removable: true }
];

for (const { name, id, fixture, patch, removable } of collections) {
  test(`${name} bloqueia leitura direta, listagem, criação, atualização e exclusão alheias`, async () => {
    const documents = [[`${name}/${id}`, fixture()]];
    if (name === 'transactions') documents.push(['categories/outsider-category', category(other)]);
    await seed(documents);
    const own = doc(client, name, id);
    await assertSucceeds(getDocFromServer(own));
    assert.equal((await assertSucceeds(getDocsFromServer(ownedQuery(client, name)))).size, 1);
    await assertFails(getDocsFromServer(collection(client, name)));
    await assertFails(getDocsFromServer(ownedQuery(client, name, other)));
    await assertSucceeds(updateDoc(own, patch));
    await assertFails(updateDoc(own, { user_id: other }));
    await assertFails(updateDoc(own, { user_id: deleteField() }));
    for (const db of [outsider, guest]) {
      const foreign = doc(db, name, id);
      await assertFails(getDocFromServer(foreign));
      await assertFails(getDocsFromServer(ownedQuery(db, name)));
      await assertFails(updateDoc(foreign, patch));
      await assertFails(deleteDoc(foreign));
      const newId = name === 'open_finance_consents' ? `${other}_itau` : 'new-record';
      const newData = fixture();
      if (name === 'open_finance_consents') newData.bank_id = 'itau';
      if (name === 'transactions') newData.category_id = 'outsider-category';
      await assertFails(setDoc(doc(db, name, newId), newData));
    }
    await (removable ? assertSucceeds(deleteDoc(own)) : assertFails(deleteDoc(own)));
  });
}

test('registros legados sem proprietário e caminhos não mapeados ficam fechados', async () => {
  const paths = ['categories/orphan', 'transactions/orphan', 'goals/orphan',
    `open_finance_consents/${owner}_nubank`, `users/${owner}/private/orphan`, 'unknown/orphan'];
  await seed(paths.map(path => [path, { private: true }]));
  for (const path of paths) {
    const ref = doc(client, path);
    await assertFails(getDocFromServer(ref));
    await assertFails(updateDoc(ref, { user_id: owner }));
    await assertFails(deleteDoc(ref));
  }
  await assertFails(setDoc(doc(client, 'unknown/new-doc'), { user_id: owner }));
});

test('primeira abertura e reinicialização executam os serviços reais sem duplicar registros', async () => {
  const service = services(client);
  const defaultPath = `categories/${owner}__default_moradia`;
  const fixedPath = `transactions/${owner}__fixed_${period}_Moradia`;
  for (const path of [defaultPath, fixedPath]) {
    assert.equal((await assertSucceeds(getDocFromServer(doc(client, path)))).exists(), false);
    await assertFails(getDocFromServer(doc(outsider, path)));
    await assertFails(getDocFromServer(doc(guest, path)));
  }
  await assertFails(setDoc(doc(outsider, defaultPath), category(other, { is_default: true })));
  await assertFails(setDoc(doc(outsider, fixedPath), {
    user_id: other, is_fixed: true, source: 'manual', amount: 0, description: 'Moradia',
    type: 'outcome', period_month: period, category_id: null
  }));
  await assertSucceeds(service.profile.saveProfile(owner, profile));
  await assertSucceeds(service.categories.createDefaultCategories(owner));
  await assertSucceeds(service.transactions.createDefaultTransactions(owner, period));
  await assertSucceeds(service.categories.createDefaultCategories(owner));
  await assertSucceeds(service.transactions.createDefaultTransactions(owner, period));
  assert.equal((await getDocsFromServer(ownedQuery(client, 'categories'))).size, 9);
  assert.equal((await getDocsFromServer(ownedQuery(client, 'transactions'))).size, 4);
  const fixed = doc(client, fixedPath);
  await assertSucceeds(service.transactions.updateAmount(fixed.id, 12));
  await assertFails(updateDoc(fixed, { description: 'Alterado' }));
  await assertFails(deleteDoc(fixed));
  await assertFails(updateDoc(doc(client, defaultPath), { is_active: false, archived_period_month: period }));
});

test('categoria ativa mantém competências, centavos e histórico durante renomeação e arquivamento', async () => {
  let currentMonth = '2026-11';
  const service = services(client, () => currentMonth);
  const categoryId = await assertSucceeds(service.categories.add(owner, newCategory));
  currentMonth = '2026-12';
  await assertSucceeds(service.categories.update(owner, categoryId, { monthly_limit: 0.31, name: 'Novo nome' }));
  const ref = doc(client, 'categories', categoryId);
  const beforeArchive = (await getDocFromServer(ref)).data();
  assert.deepEqual(beforeArchive.monthly_limits, { '2026-11': 100, '2026-12': 0.31 });
  assert.deepEqual(beforeArchive.previous_names, ['Competência']);
  await assertFails(updateDoc(ref, { monthly_limits: { '2026-12': 0.31 } }));
  await assertFails(updateDoc(ref, { previous_names: [] }));
  await assertSucceeds(service.categories.deactivate(owner, categoryId));
  const archived = (await getDocFromServer(ref)).data();
  assert.equal(archived.archived_period_month, '2026-12');
  assert.deepEqual(archived.monthly_limits, beforeArchive.monthly_limits);
  await assertFails(updateDoc(ref, { is_active: true }));
  await assertFails(updateDoc(ref, { monthly_limit: 99 }));
  await assertFails(deleteDoc(ref));
});

test('limite novo e primeiro limite legado começam na competência observada', async () => {
  const service = services(client);
  const { monthly_limits, is_active, created_period_month, ...legacy } = category(owner, { name: 'Legada' });
  await seed([['categories/legacy', legacy]]);
  const id = await assertSucceeds(service.categories.add(owner, newCategory));
  await assertSucceeds(service.categories.listForPeriod(owner, '2026-11'));
  assert.equal((await getDocFromServer(doc(client, 'categories/legacy'))).data().monthly_limits, undefined);
  await assertSucceeds(service.categories.listForPeriod(owner, period));
  for (const categoryId of [id, 'legacy']) {
    const record = (await getDocFromServer(doc(client, 'categories', categoryId))).data();
    assert.deepEqual(record.monthly_limits, { '2026-12': 100 });
  }
  await assertFails(setDoc(doc(client, 'categories/backdated'), category(owner, {
    monthly_limits: { '2026-11': 100, '2026-12': 100 }
  })));
});

test('limites rejeitam valores negativos ou não finitos', async () => {
  for (const amount of [-1, Infinity, NaN]) {
    await assertFails(setDoc(doc(client, 'categories/invalid-limit'), category(owner, {
      monthly_limit: amount, monthly_limits: { [period]: amount }
    })));
  }
  const ref = doc(client, 'categories/valid-limit');
  await assertSucceeds(setDoc(ref, category()));
  await assertFails(updateDoc(ref, { monthly_limit: Infinity }));
});

test('lançamentos preservam vínculo arquivado e permitem recategorização legítima', async () => {
  await seed([
    ['categories/owned-category', category()], ['categories/alternative', category(owner, { name: 'Alternativa' })],
    ['categories/foreign', category(other)], ['categories/income', category(owner, { type: 'income' })]
  ]);
  const service = services(client);
  const id = await assertSucceeds(service.transactions.add(owner, transaction(), new Date(2026, 11, 12)));
  const ref = doc(client, 'transactions', id);
  await assertSucceeds(service.categories.deactivate(owner, 'owned-category'));
  await assertSucceeds(service.transactions.update(id, { amount: 0.30 }));
  const historical = (await getDocFromServer(ref)).data();
  assert.equal(historical.category_id, 'owned-category');
  assert.deepEqual(historical.category_snapshot, { color: '#123456', icon: 'tag' });
  assert.equal(historical.amount, 0.30);
  for (const categoryId of ['owned-category', 'foreign', 'income', 'missing', null]) {
    await assertFails(setDoc(doc(client, 'transactions/new-transaction'), transaction(owner, { category_id: categoryId })));
  }
  await assertFails(updateDoc(ref, { category_id: 'foreign' }));
  await assertFails(updateDoc(ref, { category_snapshot: { color: '#FFFFFF', icon: 'tag' } }));
  await assertSucceeds(service.transactions.update(id, { category_id: 'alternative' }));
  assert.equal((await getDocFromServer(ref)).data().category_id, 'alternative');
});

test('consulta de lançamentos por data preserva o isolamento de novembro e dezembro', async () => {
  await seed([['categories/owned-category', category()]]);
  const { transactions } = services(client);
  for (const [month, amount] of [[10, 80], [11, 30]]) {
    await assertSucceeds(transactions.add(owner, {
      category: 'Competência', category_id: 'owned-category', description: 'Despesa', type: 'outcome', amount
    }, new Date(2026, month, 12)));
  }
  assert.equal((await assertSucceeds(transactions.listByPeriod(owner, '2026-11')))[0].amount, 80);
  assert.equal((await assertSucceeds(transactions.listByPeriod(owner, '2026-12')))[0].amount, 30);
  await assertFails(getDocsFromServer(query(collection(client, 'transactions'), orderBy('date', 'desc'))));
});

test('Open Finance simulado conecta, atualiza, lista, importa, deduplica e desconecta', async () => {
  const { consents, transactions } = services(client);
  const permissions = { balance: true, transactions: true, personalData: false };
  await assertSucceeds(consents.saveBankConsent({ ...consent(), permissions }));
  await assertSucceeds(consents.updatePermissions(owner, 'nubank', { ...permissions, balance: false }));
  await assertSucceeds(consents.updateLastSync(owner, 'nubank'));
  const [saved] = await assertSucceeds(consents.listByUser(owner));
  assert.equal(saved.permissions.balance, false);
  await assertFails(updateDoc(doc(client, 'open_finance_consents', saved.id), { bank_id: 'itau' }));
  await assertFails(setDoc(doc(outsider, 'open_finance_consents', `${owner}_itau`), { ...consent(other), bank_id: 'itau' }));
  const synthetic = [{ externalId: 'mock-entry', type: 'outcome', amount: 12, description: 'Importação',
    originalDate: '2026-12-12', bankName: 'Banco simulado' }];
  assert.equal((await assertSucceeds(transactions.importFromOpenFinance(owner, synthetic))).importedCount, 1);
  assert.equal((await assertSucceeds(transactions.importFromOpenFinance(owner, synthetic))).skippedCount, 1);
  assert.equal((await assertSucceeds(transactions.removeOpenFinanceTransactionsByBank(owner, 'Banco simulado'))).removedCount, 1);
  await assertSucceeds(consents.removeBankConsent(owner, 'nubank'));
});

test('metas pelos serviços reais aceitam criação, progresso, conclusão, reabertura e exclusão', async () => {
  const { goals } = services(client);
  const id = await assertSucceeds(goals.create(owner, { title: 'Teste', target_amount: 100,
    current_amount: 0, monthly_contribution: 10, icon: 'tag', color: '#123456' }));
  const [goal] = await assertSucceeds(goals.listAll(owner));
  assert.equal(goal.id, id);
  await assertSucceeds(goals.replaceCurrentAmount(goal, 30));
  await assertSucceeds(goals.complete(goal));
  await assertSucceeds(goals.reopen(goal));
  await assertSucceeds(goals.remove(id));
});

test('lotes próprios são atômicos e um caminho estrangeiro invalida o lote inteiro', async () => {
  const own = doc(client, 'goals/own');
  const foreign = doc(client, 'goals/foreign');
  const batch = writeBatch(client);
  batch.set(own, { user_id: owner, title: 'Meta' });
  batch.set(foreign, { user_id: other, title: 'Meta alheia' });
  await assertFails(batch.commit());
  assert.equal((await getDocsFromServer(ownedQuery(client, 'goals'))).size, 0);

  const valid = writeBatch(client);
  valid.set(doc(client, 'categories/owned-category'), category());
  valid.set(doc(client, 'transactions/linked'), transaction());
  await assertSucceeds(valid.commit());
  assert.equal((await getDocFromServer(doc(client, 'transactions/linked'))).data().category_id, 'owned-category');

  const archiveAndLink = writeBatch(client);
  archiveAndLink.update(doc(client, 'categories/owned-category'), { is_active: false, archived_period_month: period });
  archiveAndLink.set(doc(client, 'transactions/late-link'), transaction());
  await assertFails(archiveAndLink.commit());
  assert.equal((await getDocFromServer(doc(client, 'categories/owned-category'))).data().is_active, true);
});
