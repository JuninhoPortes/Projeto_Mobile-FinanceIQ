import type { Transaction } from '../database/transactionService';
import type { Category } from '../database/categoryService';
import type { MonthPeriod } from './periodService';

import {
  CategoryStatus,
  createCategoryResolver,
  financialRules,
  getCategoryMonthlyLimit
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

const getCategoryStatus = (
  spent: number,
  limit: number
): CategoryStatus => {
  if (limit <= 0) {
    return 'sem_limite';
  }

  const percentage = (spent / limit) * 100;

  if (percentage > financialRules.exceededPercentage) {
    return 'excedido';
  }

  if (percentage >= financialRules.nearLimitPercentage) {
    return 'proximo_limite';
  }

  if (percentage >= financialRules.attentionPercentage) {
    return 'atencao';
  }

  return 'controlado';
};

const groupOutcomeTransactionsByCategory = (
  transactions: Transaction[],
  categories: Category[],
  limits: Map<Category, number | null>,
  isCurrentMonth: boolean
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
          amount: current.amount + amount,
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
        limit: category ? limits.get(category) ?? null : isCurrentMonth ? 0 : null,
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
      const limit = category.limit ?? 0;
      const percentageOfLimit = limit > 0 ? (category.amount / limit) * 100 : 0;
      const remaining = limit > 0 ? limit - category.amount : null;

      return {
        ...category,
        remaining,
        percentageOfLimit,
        status: getCategoryStatus(
          category.amount,
          limit
        )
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
  }
) => {
  if (summary.budgetHistoryUnavailable) {
    return {
      title: 'Histórico de limites incompleto',
      message: 'Parte dos limites desta competência não está registrada. Os indicadores do orçamento total estão indisponíveis.'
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

  if (
    summary.balance > 0 &&
    summary.totalPlannedLimit > 0 &&
    summary.totalRemainingLimit > 0
  ) {
    return {
      title: 'Resultado positivo no período',
      message:
        `Seu saldo ficou positivo ${periodText}, com uma sobra de ${formatCurrency(summary.balance)} entre entradas e saídas. ` +
        `Além disso, suas despesas ficaram ${formatCurrency(summary.totalRemainingLimit)} abaixo do total planejado para as categorias. ` +
        `Esse é um ótimo sinal de controle: pequenas sobras, quando aparecem com frequência, podem fortalecer sua reserva financeira e abrir espaço para novos objetivos.`
    };
  }

  if (
    summary.balance > 0 &&
    summary.exceededCategoriesCount > 0
  ) {
    return {
      title: 'Saldo positivo, mas com pontos de atenção',
      message:
        `Seu saldo ficou positivo ${periodText}, o que é uma boa notícia. ` +
        `Mesmo assim, algumas categorias passaram do limite definido. Isso não significa necessariamente um problema, mas mostra onde vale observar melhor nos próximos períodos para manter o equilíbrio.`
    };
  }

  if (summary.balance < 0) {
    return {
      title: 'Atenção ao equilíbrio do período',
      message:
        `As saídas ficaram acima das entradas ${periodText}, gerando um saldo negativo de ${formatCurrency(Math.abs(summary.balance))}. ` +
        `Isso pode acontecer por imprevistos ou gastos necessários, mas acompanhar as categorias com maior peso pode ajudar você a recuperar o equilíbrio aos poucos.`
    };
  }

  if (summary.biggestExpenseCategory) {
    return {
      title: 'Categoria de maior impacto',
      message:
        `A categoria que mais pesou ${periodText} foi ${summary.biggestExpenseCategory.name}, com ${formatCurrency(summary.biggestExpenseCategory.amount)} registrados. ` +
        `Observar as categorias com maior participação ajuda a entender melhor para onde o dinheiro está indo e facilita decisões mais conscientes.`
    };
  }

  return {
    title: 'Período equilibrado',
    message:
      `O período analisado ficou equilibrado. Continue registrando suas movimentações para que o FinanceIQ consiga mostrar padrões, excessos e oportunidades de economia com mais clareza.`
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

    const totalIncome = incomeTransactions.reduce(
      (total, transaction) =>
        total + Math.abs(Number(transaction.amount) || 0),
      0
    );

    const totalOutcome = outcomeTransactions.reduce(
      (total, transaction) =>
        total + Math.abs(Number(transaction.amount) || 0),
      0
    );

    const balance =
      totalIncome - totalOutcome;

    const limits = new Map(categories.filter(category => category.type === 'outcome')
      .map(category => [category, getCategoryMonthlyLimit(category, period.periodMonth, period.isCurrentMonth)] as const));

    const groupedCategories = groupOutcomeTransactionsByCategory(
      outcomeTransactions, categories, limits, period.isCurrentMonth
    );
    const monthlyLimits = Array.from(limits.values());
    const budgetHistoryUnavailable = !period.isCurrentMonth && (
      monthlyLimits.some(limit => limit === null) ||
      groupedCategories.some(category => category.amount > 0 && category.limit === null)
    );

    const topCategories =
      completeCategoryPercentages(
        groupedCategories,
        totalOutcome
      );

    const totalPlannedLimit = monthlyLimits.reduce<number>((total, limit) => total + (limit ?? 0), 0);

    const totalRemainingLimit =
      totalPlannedLimit - totalOutcome;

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
        exceededCategoriesCount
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