import type { Transaction } from '../database/transactionService';
import type { Category } from '../database/categoryService';
import type { MonthPeriod } from './periodService';

import {
  CategoryStatus,
  createCategoryResolver,
  getBudgetRemaining,
  getBudgetUsagePercentage,
  getCategoryBudgetUsage,
  getCategoryMonthlyLimit,
  sumBudgetAmounts
} from '../constants/financialRules';

export interface ReportCategoryItem {
  key: string;
  name: string;
  amount: number;
  limit: number | null;
  remaining: number | null;
  percentageOfExpenses: number;
  percentageOfLimit: number;
  status: CategoryStatus;
  transactionsCount: number;
  color: string;
  icon: string;
}

export interface ReportSummary {
  period: MonthPeriod;
  totalIncome: number;
  totalOutcome: number;
  balance: number;
  totalPlannedLimit: number;
  totalRemainingLimit: number;
  budgetHistoryUnavailable: boolean;
  incomeTransactionsCount: number;
  outcomeTransactionsCount: number;
  totalTransactionsCount: number;
  biggestExpenseCategory?: ReportCategoryItem;
  topCategories: ReportCategoryItem[];
  incomePercentage: number;
  outcomePercentage: number;
  insightTitle: string;
  insightMessage: string;
  balanceStatus: 'positivo' | 'negativo' | 'neutro';
}

const formatCurrency = (value: number) => {
  return value.toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL'
  });
};

const monthlyBudgetMessages = {
  historico_incompleto: 'Parte dos limites desta competência não está registrada. Os indicadores do orçamento total estão indisponíveis.',
  sem_despesas: 'Ainda não há despesas registradas no período.',
  sem_orcamento: 'O período está sem orçamento definido. Configure limites nas categorias de despesa para acompanhar o orçamento mensal.',
  dentro_do_planejado: 'Menos da metade do orçamento mensal foi utilizada.',
  em_acompanhamento: 'Você já utilizou pelo menos metade do orçamento mensal.',
  proximo_do_limite: 'O orçamento mensal está próximo de atingir o limite planejado.',
  no_limite: 'As despesas atingiram o limite do orçamento mensal.',
  excedido: 'As despesas ultrapassaram o orçamento mensal planejado.'
};

export type MonthlyBudgetStatus = keyof typeof monthlyBudgetMessages;

export const getMonthlyBudgetUsage = (
  totalOutcome: number,
  totalPlannedLimit: number,
  budgetHistoryUnavailable = false
) => {
  if (budgetHistoryUnavailable) {
    return { status: 'historico_incompleto' as const, percentage: null, message: monthlyBudgetMessages.historico_incompleto };
  }

  const percentage = getBudgetUsagePercentage(totalOutcome, totalPlannedLimit);
  const remaining = getBudgetRemaining(totalPlannedLimit, totalOutcome);

  let status: MonthlyBudgetStatus;

  if (totalOutcome === 0) {
    status = 'sem_despesas';
  } else if (percentage === null) {
    status = 'sem_orcamento';
  } else if (remaining < 0) {
    status = 'excedido';
  } else if (remaining === 0) {
    status = 'no_limite';
  } else if (percentage < 50) {
    status = 'dentro_do_planejado';
  } else if (percentage < 75) {
    status = 'em_acompanhamento';
  } else {
    status = 'proximo_do_limite';
  }

  return {
    status,
    percentage,
    message: monthlyBudgetMessages[status]
  };
};

const groupOutcomeTransactionsByCategory = (
  transactions: Transaction[],
  categories: Category[],
  limits: Map<Category, number | null>
): ReportCategoryItem[] => {
  const groupedCategories = new Map<string, ReportCategoryItem>();
  const resolveCategory = createCategoryResolver(categories);

  transactions.forEach(transaction => {
    const categoryName =
      transaction.category || 'Outros';

    const category = resolveCategory(transaction);
    const categoryId = transaction.category_id ?? category?.id;
    const key = categoryId ? 'id:' + categoryId : 'name:' + categoryName;
    const current = groupedCategories.get(key);

    const amount =
      Math.abs(Number(transaction.amount) || 0);

    if (current) {
      groupedCategories.set(
        key,
        {
          ...current,
          amount: sumBudgetAmounts([current.amount, amount]),
          transactionsCount: current.transactionsCount + 1
        }
      );

      return;
    }

    groupedCategories.set(
      key,
      {
        key,
        name: categoryName,
        amount,
        limit: category ? limits.get(category) ?? null : null,
        remaining: null,
        percentageOfExpenses: 0,
        percentageOfLimit: 0,
        status: 'sem_limite',
        transactionsCount: 1,
        color: transaction.category_snapshot?.color || category?.color || '#1B365D',
        icon: transaction.category_snapshot?.icon || category?.icon || 'tag'
      }
    );
  });

  return Array.from(groupedCategories.values())
    .map((category) => {
      const usage = getCategoryBudgetUsage(category.amount, category.limit ?? 0);

      return {
        ...category,
        remaining: usage.percentage === null ? null : usage.remaining,
        percentageOfLimit: usage.percentage ?? 0,
        status: usage.status
      };
    })
    .sort((a, b) => b.amount - a.amount);
};

const completeCategoryPercentages = (
  categories: ReportCategoryItem[],
  totalOutcome: number
) => {
  return categories.map((category) => {
    const percentageOfExpenses =
      totalOutcome > 0
        ? (category.amount / totalOutcome) * 100
        : 0;

    return {
      ...category,
      percentageOfExpenses
    };
  });
};

const generateReportInsight = (
  summary: {
    period: MonthPeriod;
    budgetHistoryUnavailable: boolean;
    totalIncome: number;
    totalOutcome: number;
    balance: number;
    totalPlannedLimit: number;
    totalRemainingLimit: number;
    biggestExpenseCategory?: ReportCategoryItem;
    exceededCategoriesCount: number;
    atLimitCategoriesCount: number;
  }
) => {
  const budget = getMonthlyBudgetUsage(
    summary.totalOutcome,
    summary.totalPlannedLimit,
    summary.budgetHistoryUnavailable
  );

  if (budget.status === 'historico_incompleto') {
    return {
      title: 'Histórico de limites incompleto',
      message: budget.message
    };
  }

  const periodText = summary.period.isCurrentMonth
    ? 'até agora neste mês'
    : `em ${summary.period.label}`;

  if (
    summary.totalIncome === 0 &&
    summary.totalOutcome === 0
  ) {
    return {
      title: 'Sem movimentações no período',
      message:
        `Ainda não existem lançamentos registrados ${periodText}. ` +
        `Quando você adicionar entradas e saídas, o FinanceIQ vai montar uma análise consolidada para ajudar na sua organização financeira.`
    };
  }

  const remainingMessage =
    budget.percentage !== null &&
    budget.percentage > 0 &&
    budget.percentage < 100
      ? ` Restam ${formatCurrency(summary.totalRemainingLimit)} no orçamento do mês.`
      : '';
  const categoryMessage =
    summary.exceededCategoriesCount === 1
      ? ' Uma categoria ultrapassou o próprio limite mensal.'
      : summary.exceededCategoriesCount > 1
        ? ` ${summary.exceededCategoriesCount} categorias ultrapassaram seus limites mensais individuais.`
        : '';
  const atLimitCategoryMessage = summary.atLimitCategoriesCount === 1
    ? ' Uma categoria atingiu o próprio limite mensal.'
    : summary.atLimitCategoriesCount > 1
      ? ` ${summary.atLimitCategoriesCount} categorias atingiram seus limites mensais individuais.`
      : '';
  const budgetFeedback = budget.message + remainingMessage + atLimitCategoryMessage + categoryMessage;

  if (summary.balance > 0) {
    return {
      title: 'Resultado positivo no período',
      message:
        `Seu saldo ficou positivo ${periodText}, com uma sobra de ${formatCurrency(summary.balance)} entre entradas e saídas. ` +
        budgetFeedback
    };
  }

  if (summary.balance < 0) {
    return {
      title: 'Atenção ao equilíbrio do período',
      message:
        `As saídas ficaram acima das entradas ${periodText}, gerando um saldo negativo de ${formatCurrency(Math.abs(summary.balance))}. ` +
        budgetFeedback
    };
  }

  if (summary.biggestExpenseCategory) {
    return {
      title: 'Categoria de maior impacto',
      message:
        `A categoria que mais pesou ${periodText} foi ${summary.biggestExpenseCategory.name}, com ${formatCurrency(summary.biggestExpenseCategory.amount)} registrados. ` +
        budgetFeedback
    };
  }

  return {
    title: 'Período equilibrado',
    message: budgetFeedback
  };
};

export const reportAnalysisService = {
  generateMonthlyReport: (
    transactions: Transaction[],
    categories: Category[],
    period: MonthPeriod
  ): ReportSummary => {
    const periodTransactions = transactions.filter(transaction =>
      !transaction.period_month || transaction.period_month === period.periodMonth
    );

    const incomeTransactions = periodTransactions.filter(
      transaction => transaction.type === 'income'
    );

    const outcomeTransactions = periodTransactions.filter(
      transaction => transaction.type === 'outcome'
    );

    const totalIncome = sumBudgetAmounts(incomeTransactions.map(transaction =>
      Math.abs(Number(transaction.amount) || 0)
    ));
    const totalOutcome = sumBudgetAmounts(outcomeTransactions.map(transaction =>
      Math.abs(Number(transaction.amount) || 0)
    ));

    const balance =
      totalIncome - totalOutcome;

    const limits = new Map(categories.filter(category => category.type === 'outcome')
      .map(category => [category, getCategoryMonthlyLimit(category, period.periodMonth)] as const));

    const groupedCategories = groupOutcomeTransactionsByCategory(
      outcomeTransactions, categories, limits
    );
    const monthlyLimits = Array.from(limits.values());
    const budgetHistoryUnavailable = monthlyLimits.some(limit => limit === null) ||
      groupedCategories.some(category => category.amount > 0 && category.limit === null);

    const topCategories =
      completeCategoryPercentages(
        groupedCategories,
        totalOutcome
      );

    const totalPlannedLimit = sumBudgetAmounts(monthlyLimits.map(limit => limit ?? 0));

    const totalRemainingLimit = getBudgetRemaining(totalPlannedLimit, totalOutcome);

    const totalMovement =
      totalIncome + totalOutcome;

    const incomePercentage =
      totalMovement > 0
        ? (totalIncome / totalMovement) * 100
        : 0;

    const outcomePercentage =
      totalMovement > 0
        ? (totalOutcome / totalMovement) * 100
        : 0;

    const biggestExpenseCategory =
      topCategories[0];

    const exceededCategoriesCount =
      topCategories.filter(
        category => category.status === 'excedido'
      ).length;

    const balanceStatus =
      balance > 0
        ? 'positivo'
        : balance < 0
          ? 'negativo'
          : 'neutro';

    const insight =
      generateReportInsight({
        period,
        budgetHistoryUnavailable,
        totalIncome,
        totalOutcome,
        balance,
        totalPlannedLimit,
        totalRemainingLimit,
        biggestExpenseCategory,
        exceededCategoriesCount,
        atLimitCategoriesCount: topCategories.filter(category => category.status === 'no_limite').length
      });

    return {
      period,
      totalIncome,
      totalOutcome,
      balance,
      totalPlannedLimit,
      totalRemainingLimit,
      budgetHistoryUnavailable,
      incomeTransactionsCount: incomeTransactions.length,
      outcomeTransactionsCount: outcomeTransactions.length,
      totalTransactionsCount: periodTransactions.length,
      biggestExpenseCategory,
      topCategories,
      incomePercentage,
      outcomePercentage,
      insightTitle: insight.title,
      insightMessage: insight.message,
      balanceStatus
    };
  }
};
