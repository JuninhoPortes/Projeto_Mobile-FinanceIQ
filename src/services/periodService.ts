export interface MonthPeriod {
  year: number;
  month: number;
  periodMonth: string;
  startDate: Date;
  endDate: Date;
  label: string;
  isCurrentMonth: boolean;
}

const monthNames = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro'
];

const padNumber = (value: number) => {
  return String(value).padStart(2, '0');
};

const parseDateString = (value: string): Date | null => {
  const parts = /^(\d{4})-(\d{2})-(\d{2})(?=$|T| )/.exec(value);
  if (!parts) return null;

  const [, year, month, day] = parts.map(Number);
  const localDate = new Date(2000, 0, 1);
  localDate.setFullYear(year, month - 1, day);
  if (year < 1 || localDate.getFullYear() !== year || localDate.getMonth() !== month - 1 || localDate.getDate() !== day) {
    return null;
  }

  // A data sem hora é um dia civil, mesmo em fusos a oeste de UTC.
  return value.length === 10 ? localDate : new Date(value);
};

export const getDateFromValue = (value: unknown): Date | null => {
  let date: Date | null = null;
  if (value instanceof Date) {
    date = value;
  } else if (typeof value === 'string') {
    date = parseDateString(value);
  } else if (value && typeof value === 'object') {
    if ('toDate' in value && typeof value.toDate === 'function') {
      date = value.toDate();
    } else if ('seconds' in value && typeof value.seconds === 'number') {
      date = new Date(value.seconds * 1000);
    }
  }
  return date instanceof Date && Number.isFinite(date.getTime()) ? date : null;
};

export const getTransactionDate = (transaction: { original_date?: string; date?: unknown }): Date | null =>
  getDateFromValue(transaction.original_date) ?? getDateFromValue(transaction.date);

export const formatLocalDate = (date: Date): string =>
  `${padNumber(date.getDate())}/${padNumber(date.getMonth() + 1)}/${String(date.getFullYear()).padStart(4, '0')}`;

export const periodService = {
  getPeriodMonthFromDate: (date: Date) => {
    const year = date.getFullYear();
    const month = date.getMonth() + 1;

    return `${year}-${padNumber(month)}`;
  },

  getCurrentPeriodMonth: () => {
    return periodService.getPeriodMonthFromDate(
      new Date()
    );
  },

  getMonthPeriodFromDate: (
    referenceDate: Date
  ): MonthPeriod => {
    const year = referenceDate.getFullYear();
    const monthIndex = referenceDate.getMonth();
    const month = monthIndex + 1;

    const startDate = new Date(
      year,
      monthIndex,
      1,
      0,
      0,
      0,
      0
    );

    const endDate = new Date(
      year,
      monthIndex + 1,
      0,
      23,
      59,
      59,
      999
    );

    const today = new Date();

    const isCurrentMonth =
      today.getFullYear() === year &&
      today.getMonth() === monthIndex;

    return {
      year,
      month,
      periodMonth: `${year}-${padNumber(month)}`,
      startDate,
      endDate,
      label: `${monthNames[monthIndex]} ${year}`,
      isCurrentMonth
    };
  },

  getCurrentMonthPeriod: () => {
    return periodService.getMonthPeriodFromDate(
      new Date()
    );
  },

  getPreviousMonthPeriod: (
    referenceDate: Date = new Date()
  ) => {
    return periodService.getMonthPeriodFromDate(
      new Date(
        referenceDate.getFullYear(),
        referenceDate.getMonth() - 1,
        1
      )
    );
  },

  getNextMonthPeriod: (
    referenceDate: Date
  ) => {
    return periodService.getMonthPeriodFromDate(
      new Date(
        referenceDate.getFullYear(),
        referenceDate.getMonth() + 1,
        1
      )
    );
  },

  getPreviousPeriod: (
    period: MonthPeriod
  ) => {
    return periodService.getMonthPeriodFromDate(
      new Date(
        period.year,
        period.month - 2,
        1
      )
    );
  },

  getNextPeriod: (
    period: MonthPeriod
  ) => {
    return periodService.getMonthPeriodFromDate(
      new Date(
        period.year,
        period.month,
        1
      )
    );
  }
};
