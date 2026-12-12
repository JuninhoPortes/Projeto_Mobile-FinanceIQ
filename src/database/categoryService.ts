import {
  addDoc,
  collection,
  doc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  where
} from 'firebase/firestore';

import { db } from '../../firebaseConfig';
import { defaultCategories, CategoryType } from '../constants/defaultCategories';
import { isActiveCategory, normalizeCategoryName } from '../constants/financialRules';
import { periodService } from '../services/periodService';

export interface Category {
  id?: string;
  user_id: string;
  name: string;
  icon: string;
  color: string;
  monthly_limit: number;
  monthly_limits?: Record<string, number>;
  created_period_month?: string;
  archived_period_month?: string;
  previous_names?: string[];
  type: CategoryType;
  description?: string;
  is_default: boolean;
  is_active: boolean;
  created_at?: any;
  updated_at?: any;
}

export interface NewCategory {
  name: string;
  icon: string;
  color: string;
  monthly_limit: number;
  type: CategoryType;
  description?: string;
}

const COLLECTION_NAME = 'categories';

const listUserCategories = async (userId: string): Promise<Category[]> => {
  const snapshot = await getDocs(query(
    collection(db, COLLECTION_NAME),
    where('user_id', '==', userId)
  ));

  return snapshot.docs.map(document => {
    const category = document.data() as Category;
    return { ...category, id: document.id, is_active: isActiveCategory(category) };
  }).sort((a, b) => a.type === b.type
    ? a.name.localeCompare(b.name)
    : a.type === 'outcome' ? -1 : 1);
};

const newCategoryData = (userId: string, category: NewCategory, isDefault: boolean) => {
  const month = periodService.getCurrentPeriodMonth();
  return {
    ...category,
    name: category.name.trim(),
    description: category.description ?? '',
    user_id: userId,
    is_default: isDefault,
    is_active: true,
    created_period_month: month,
    ...(category.type === 'outcome' && { monthly_limits: { [month]: category.monthly_limit } }),
    created_at: serverTimestamp(),
    updated_at: serverTimestamp()
  };
};

const hasActiveName = (categories: Category[], name: string, exceptId?: string) =>
  categories.some(category => isActiveCategory(category) &&
    (!exceptId || category.id !== exceptId) &&
    normalizeCategoryName(category.name) === normalizeCategoryName(name));

const hasBudgetHistory = (category: Category) => Object.keys(category.monthly_limits ?? {}).length > 0;

const getInitialMonthlyLimit = (category: Category) => {
  const limit = Number(category.monthly_limit);
  return Number.isFinite(limit) && limit > 0 ? limit : 0;
};

const updateOwnedCategory = async (
  userId: string,
  id: string,
  changes: (category: Category) => Partial<Category> | undefined
): Promise<Category> => {
  const ref = doc(db, COLLECTION_NAME, id);
  return runTransaction(db, async transaction => {
    const snapshot = await transaction.get(ref);
    const category = snapshot.data() as Category | undefined;
    if (!category || category.user_id !== userId) throw new Error('Categoria não encontrada.');

    const patch = changes(category);
    if (patch) transaction.update(ref, { ...patch, updated_at: serverTimestamp() });
    return { ...category, ...patch, id };
  });
};

const archiveCategory = async (userId: string, id: string) => {
  const month = periodService.getCurrentPeriodMonth();
  await updateOwnedCategory(userId, id, category => {
    if (category.is_default) throw new Error('Categorias padrão não podem ser arquivadas.');
    if (!isActiveCategory(category)) return;
    if (periodService.getCurrentPeriodMonth() !== month ||
        Object.keys(category.monthly_limits ?? {}).some(effectiveMonth => effectiveMonth > month)) {
      throw new Error('A competência mudou. Atualize a tela e tente novamente.');
    }
    return {
      is_active: false,
      archived_period_month: month,
      ...(category.type === 'outcome' && !hasBudgetHistory(category) && {
        monthly_limits: { [month]: getInitialMonthlyLimit(category) }
      })
    };
  });
};

export const categoryService = {
  createDefaultCategories: async (userId: string) => {
    const categories = await listUserCategories(userId);
    const names = new Set(categories.flatMap(category =>
      [category.name, ...(category.is_default ? category.previous_names ?? [] : [])].map(normalizeCategoryName)
    ));

    for (const category of defaultCategories) {
      const name = normalizeCategoryName(category.name);
      if (names.has(name)) continue;

      // O ID fixo evita duplicar categorias padrão em inicializações simultâneas.
      const ref = doc(db, COLLECTION_NAME, userId + '__default_' + encodeURIComponent(name));
      await runTransaction(db, async transaction => {
        if ((await transaction.get(ref)).exists()) return;
        transaction.set(ref, newCategoryData(userId, category, true));
      });
    }
  },

  listActive: async (userId: string): Promise<Category[]> =>
    (await listUserCategories(userId)).filter(isActiveCategory),

  listAll: async (userId: string, options?: { includeArchived: boolean }): Promise<Category[]> => {
    await categoryService.createDefaultCategories(userId);
    return options?.includeArchived ? listUserCategories(userId) : categoryService.listActive(userId);
  },

  listForPeriod: async (userId: string, periodMonth: string): Promise<Category[]> => {
    if (periodMonth !== periodService.getCurrentPeriodMonth()) return listUserCategories(userId);

    await categoryService.createDefaultCategories(userId);
    const categories = await listUserCategories(userId);
    return Promise.all(categories.map(category => {
      if (!category.id || category.type !== 'outcome' ||
          !isActiveCategory(category) || hasBudgetHistory(category)) return category;

      // O primeiro orçamento observado vale a partir da competência corrente.
      return updateOwnedCategory(userId, category.id, current => {
        if (current.type !== 'outcome' || !isActiveCategory(current) || hasBudgetHistory(current) ||
            periodService.getCurrentPeriodMonth() !== periodMonth) return;
        return { monthly_limits: { [periodMonth]: getInitialMonthlyLimit(current) } };
      });
    }));
  },

  add: async (userId: string, category: NewCategory) => {
    if (!Number.isFinite(category.monthly_limit) || category.monthly_limit < 0) {
      throw new Error('Limite mensal inválido.');
    }
    if (hasActiveName(await listUserCategories(userId), category.name)) {
      throw new Error('Já existe uma categoria com esse nome.');
    }
    const ref = await addDoc(collection(db, COLLECTION_NAME), newCategoryData(userId, category, false));
    return ref.id;
  },

  update: async (userId: string, id: string, data: Partial<NewCategory>) => {
    const month = periodService.getCurrentPeriodMonth();
    const { name, monthly_limit, ...fields } = data;
    const cleanFields = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
    if (name !== undefined && hasActiveName(await listUserCategories(userId), name, id)) {
      throw new Error('Já existe uma categoria com esse nome.');
    }

    await updateOwnedCategory(userId, id, category => {
      if (!isActiveCategory(category)) throw new Error('Categoria arquivada.');
      if (data.type !== undefined && data.type !== category.type) {
        throw new Error('O tipo de uma categoria existente não pode ser alterado.');
      }
      const patch: Partial<Category> = { ...cleanFields };
      if (name !== undefined && name.trim() !== category.name) {
        patch.name = name.trim();
        patch.previous_names = [...new Set([...(category.previous_names ?? []), category.name])];
      }
      if (monthly_limit !== undefined) {
        if (!Number.isFinite(monthly_limit) || monthly_limit < 0) throw new Error('Limite mensal inválido.');
        patch.monthly_limit = monthly_limit;
        if (category.type === 'outcome') {
          const limits = category.monthly_limits ?? {};
          if (Object.keys(limits).some(effectiveMonth => effectiveMonth > month) ||
              periodService.getCurrentPeriodMonth() !== month) {
            throw new Error('A competência mudou. Atualize a tela e tente novamente.');
          }
          patch.monthly_limits = { ...limits, [month]: monthly_limit };
        }
      }
      return patch;
    });
  },

  updateMonthlyLimit: async (userId: string, id: string, monthlyLimit: number) => {
    await categoryService.update(userId, id, { monthly_limit: monthlyLimit });
  },

  deactivate: archiveCategory,
  remove: archiveCategory
};
