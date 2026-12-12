const { loadTypeScript } = require('./receiptTestRuntime.cjs');

const financialRules = loadTypeScript('src/constants/financialRules.ts', {}, { Date });
const periods = loadTypeScript('src/services/periodService.ts', {}, { Date });
const defaultCategories = loadTypeScript('src/constants/defaultCategories.ts');

const category = (overrides = {}) => ({
  user_id: 'ana', name: 'Alimentação', color: '#226633', icon: 'food', monthly_limit: 500,
  type: 'outcome', is_default: false, is_active: true, ...overrides
});

const expense = (overrides = {}) => ({
  user_id: 'ana', description: 'Mercado', category: 'Alimentação', amount: 250,
  type: 'outcome', period_month: '2026-01', date: new Date(2026, 0, 10), ...overrides
});

function financialHistoryRuntime(initialCategories = {}, initialTransactions = {}) {
  const tables = {
    categories: new Map(Object.entries(initialCategories)),
    transactions: new Map(Object.entries(initialTransactions))
  };
  let clock = new Date(2026, 0, 2, 12);
  let sequence = 0;
  const periodService = {
    ...periods.periodService,
    getCurrentPeriodMonth: () => periods.periodService.getPeriodMonthFromDate(clock)
  };
  const doc = (dbOrCollection, collection, id) => collection === undefined
    ? { collection: dbOrCollection, id: `created-${++sequence}` }
    : { collection, id };
  const snapshot = (ref, data) => ({ id: ref.id, exists: () => data !== undefined, data: () => data });
  const update = (ref, data) => tables[ref.collection].set(ref.id, { ...tables[ref.collection].get(ref.id), ...data });
  const dateToTimestamp = date => ({ seconds: date.getTime() / 1000 });
  let previous = Promise.resolve();
  const firestore = {
    collection: (_db, path) => path,
    query: (collection, ...filters) => ({ collection, filters: filters.filter(Boolean) }),
    where: (field, _operator, value) => ({ field, value }),
    orderBy: () => undefined,
    getDocs: async ({ collection, filters }) => {
      const docs = Array.from(tables[collection]).filter(([, data]) =>
        filters.every(({ field, value }) => data[field] === value)
      ).map(([id, data]) => snapshot({ id }, data));
      return { docs, empty: docs.length === 0, forEach: callback => docs.forEach(callback) };
    },
    doc,
    addDoc: async (collection, data) => {
      const ref = doc(collection);
      tables[collection].set(ref.id, data);
      return ref;
    },
    updateDoc: async (ref, patch) => update(ref, patch),
    runTransaction: (_db, work) => {
      const result = previous.then(async () => {
        const pending = [];
        const value = await work({
          get: async ref => snapshot(ref, tables[ref.collection].get(ref.id)),
          set: (ref, data) => pending.push(() => tables[ref.collection].set(ref.id, data)),
          update: (ref, patch) => pending.push(() => update(ref, patch))
        });
        pending.forEach(write => write());
        return value;
      });
      previous = result.catch(() => {});
      return result;
    },
    serverTimestamp: () => dateToTimestamp(clock),
    Timestamp: { fromDate: dateToTimestamp }
  };
  const dependencies = {
    'firebase/firestore': firestore,
    '../../firebaseConfig': { db: {} },
    '../constants/financialRules': financialRules,
    '../services/periodService': { ...periods, periodService }
  };
  const { categoryService } = loadTypeScript('src/database/categoryService.ts', {
    ...dependencies, '../constants/defaultCategories': defaultCategories
  }, { Date });
  const { transactionService } = loadTypeScript('src/database/transactionService.ts', {
    ...dependencies, './categoryService': { categoryService }
  }, { Date });
  return {
    categories: tables.categories, transactions: tables.transactions, categoryService, transactionService,
    setDate: (year, month, day = 2) => { clock = new Date(year, month - 1, day, 12); }
  };
}

module.exports = { category, expense, financialHistoryRuntime, financialRules, periods };
