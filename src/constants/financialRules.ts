import type { Category } from '../database/categoryService';
import type { Transaction } from '../database/transactionService';

export type CategoryStatus =
  | 'controlado'
  | 'atencao'
  | 'proximo_limite'
  | 'excedido'
  | 'sem_limite';

export const financialRules = {
  attentionPercentage: 60,
  nearLimitPercentage: 85,
  exceededPercentage: 100
};

const toBudgetCents = (amount: number) => {
  const cents = amount * 100;
  const wholeCents = Math.round(cents);

  // Corrige o ruído de ponto flutuante das somas em reais sem descartar frações de centavo.
  return Math.abs(cents - wholeCents) <= Math.abs(cents) * Number.EPSILON * 4
    ? wholeCents
    : cents;
};

export const getBudgetUsagePercentage = (spent: number, limit: number): number | null =>
  limit > 0 ? (toBudgetCents(spent) / toBudgetCents(limit)) * 100 : null;

export const getBudgetRemaining = (limit: number, spent: number): number =>
  (toBudgetCents(limit) - toBudgetCents(spent)) / 100;

export const sumBudgetAmounts = (amounts: number[]): number =>
  amounts.reduce((total, amount) => total + toBudgetCents(amount), 0) / 100;

export const getCategoryBudgetUsage = (spent: number, limit: number) => {
  const percentage = getBudgetUsagePercentage(spent, limit);
  const remaining = getBudgetRemaining(limit, spent);
  let status: CategoryStatus;

  if (percentage === null) {
    status = 'sem_limite';
  } else if (percentage > financialRules.exceededPercentage) {
    status = 'excedido';
  } else if (percentage >= financialRules.nearLimitPercentage) {
    status = 'proximo_limite';
  } else if (percentage >= financialRules.attentionPercentage) {
    status = 'atencao';
  } else {
    status = 'controlado';
  }

  return { percentage, remaining, status };
};

export const categoryStatusLabels: Record<CategoryStatus, string> = {
  controlado: 'Controlado',
  atencao: 'Atenção',
  proximo_limite: 'Próximo do limite',
  excedido: 'Excedido',
  sem_limite: 'Sem limite definido'
};

export const categoryStatusDescriptions: Record<CategoryStatus, string> = {
  controlado: 'A categoria está dentro de um uso saudável do orçamento mensal.',
  atencao: 'A categoria já consumiu uma parte relevante do orçamento mensal.',
  proximo_limite: 'A categoria está próxima de atingir o limite planejado.',
  excedido: 'A categoria ultrapassou o limite mensal definido.',
  sem_limite: 'A categoria ainda não possui um limite mensal configurado.'
};
export const isActiveCategory = (category: Category) => category.is_active !== false;

export const normalizeCategoryName = (name: string) => name.trim().toLowerCase().normalize('NFC');

const normalizeLegacyCategoryName = (name: string) => {
  const normalized = normalizeCategoryName(name).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return ['geral', 'outro', 'sem categoria'].includes(normalized) ? 'outros' : normalized;
};

const timestampMillis = (value: unknown): number | undefined => {
  if (value && typeof value === 'object' && 'seconds' in value && typeof value.seconds === 'number') {
    const fraction = 'nanoseconds' in value && typeof value.nanoseconds === 'number' ? value.nanoseconds / 1e6 : 0;
    return value.seconds * 1000 + fraction;
  }
  if (typeof value === 'string' || value instanceof Date) {
    const millis = new Date(value).getTime();
    return Number.isFinite(millis) ? millis : undefined;
  }
  return undefined;
};

export const createCategoryResolver = (categories: Category[]) => {
  const byId = new Map(categories.map(category => [category.id, category]));

  return (transaction: Transaction): Category | undefined => {
    const matchesOwnerAndType = (category: Category) => category.type === transaction.type &&
      (!transaction.user_id || category.user_id === transaction.user_id);

    if (transaction.category_id !== undefined) {
      const category = transaction.category_id ? byId.get(transaction.category_id) : undefined;
      return category && matchesOwnerAndType(category) ? category : undefined;
    }

    const recordedAt = timestampMillis(transaction.created_at) ?? timestampMillis(transaction.date);
    const name = normalizeLegacyCategoryName(transaction.category || '');
    const matches = categories.filter(category => {
      const createdAt = timestampMillis(category.created_at);
      return matchesOwnerAndType(category) &&
        (createdAt === undefined || recordedAt === undefined || createdAt <= recordedAt) &&
        [category.name, ...(category.previous_names ?? [])].some(candidate =>
          normalizeLegacyCategoryName(candidate) === name);
    });

    // A associação por nome só é usada quando há um único candidato compatível.
    return matches.length === 1 ? matches[0] : undefined;
  };
};

export const getCategoryMonthlyLimit = (
  category: Category,
  periodMonth: string,
  isCurrentMonth = false
): number | null => {
  const createdAt = timestampMillis(category.created_at);
  const created = createdAt === undefined ? undefined : new Date(createdAt);
  const createdMonth = category.created_period_month ?? (created &&
    `${created.getFullYear()}-${String(created.getMonth() + 1).padStart(2, '0')}`);

  if ((createdMonth && periodMonth < createdMonth) ||
      (category.archived_period_month && periodMonth > category.archived_period_month)) {
    return 0;
  }

  const limits = category.monthly_limits ?? {};
  const months = Object.keys(limits);
  const effectiveMonth = months.sort().reverse().find(month => month <= periodMonth);
  if (effectiveMonth) {
    const amount = limits[effectiveMonth];
    return Number.isFinite(amount) && amount >= 0 ? amount : null;
  }

  if (isCurrentMonth && isActiveCategory(category) && months.length === 0) {
    return Math.max(0, Number(category.monthly_limit) || 0);
  }

  return null;
};
