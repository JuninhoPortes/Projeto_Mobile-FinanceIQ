import { feedback } from '../components/feedback/feedbackStore';
import { FeedbackModal as Modal, FeedbackNotice, FieldError } from '../components/feedback/Feedback';
import React, { useCallback, useState, useEffect, useRef } from 'react';

import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  SafeAreaView,
  TouchableOpacity,
  TextInput,
  KeyboardAvoidingView,
  Platform,
  TouchableWithoutFeedback,
  Keyboard,
  BackHandler
} from 'react-native';

import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import { createCategoryResolver } from '../constants/financialRules';

import {
  transactionService,
  Transaction
} from '../database/transactionService';

import {
  categoryService,
  Category
} from '../database/categoryService';

import {
  categorySuggestionService,
  CategorySuggestion
} from '../services/categorySuggestionService';

import { auth } from '../../firebaseConfig';
import ReceiptImportSection from '../components/ReceiptImportSection';
import { prepareReceiptFormPatch } from '../services/receiptFormService';
import { formatLocalDate, getTransactionDate } from '../services/periodService';
import type { ReceiptAnalysisResult } from '../types/receipt';

const formatDateInput = (value: string) => {
  const digits = value.replace(/\D/g, '').slice(0, 8);
  return [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4)].filter(Boolean).join('/');
};

const parseDateInput = (value: string): Date | null => {
  if (!/^\d{2}\/\d{2}\/\d{4}$/.test(value)) return null;

  const [day, month, year] = value.split('/').map(Number);
  const date = new Date();
  date.setFullYear(year, month - 1, day);

  return year > 0 && date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
    ? date
    : null;
};

export default function Lancamentos() {

  // =========================
  // STATES
  // =========================
  const [modalVisible, setModalVisible] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [fieldError, setFieldError] = useState<{ field: 'amount' | 'description' | 'date' | 'category'; message: string }>();
  const clearFieldError = (field: NonNullable<typeof fieldError>['field']) =>
    setFieldError(current => current?.field === field ? undefined : current);
  const [hasReceiptToReview, setHasReceiptToReview] = useState(false);
  const savingRef = useRef(false);
  const receiptFormOpenRef = useRef(false);
  const receiptFormSessionRef = useRef(0);
  const receiptFormRevisionRef = useRef(0);
  // null: sem escolha manual; '': seleção manual desmarcada ou incompatível.
  // Depois de intervir, o usuário mantém o controle até uma nova sessão.
  const manualCategoryRef = useRef<string | null>(null);
  const automaticCategoryRef = useRef<string | null>(null);
  const receiptFormSession = receiptFormSessionRef.current;
  const receiptCategoryOverrideRef = useRef<{
    description: string;
    type: 'income' | 'outcome';
  } | null>(null);

  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [loadErrorOwner, setLoadErrorOwner] = useState<string>();

  const [description, setDescription] = useState('');

  const [amount, setAmount] = useState('');

  const [dateInput, setDateInput] = useState('');

  const [type, setType] =
    useState<'income' | 'outcome'>('outcome');

  const [categoryHistory, setCategoryHistory] =
    useState<Category[]>([]);

  const [selectedCategoryName, setSelectedCategoryName] =
    useState('');
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | undefined>(undefined);

  const [categorySuggestion, setCategorySuggestion] =
    useState<CategorySuggestion | null>(null);

  const [editingTransaction, setEditingTransaction] =
    useState<Transaction | null>(null);

  const [editMode, setEditMode] =
  useState<'replace' | 'add'>('replace');

  const user = auth.currentUser;

  // =========================
  // FUNÇÃO DE MÁSCARA MONETÁRIA
  // =========================
  const formatMoney = (text: string) => {
    const cleanText = text.replace(/\D/g, '');

    if (!cleanText) {
      return '';
    }

    const valueFloat = parseFloat(cleanText) / 100;

    return valueFloat.toLocaleString('pt-BR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  };

  const moneyToFloat = (valueStr: string): number => {
    if (!valueStr) return 0;

    const cleanStr = valueStr
      .replace(/\./g, '')
      .replace(',', '.');

    return parseFloat(cleanStr);
  };

  const floatToMoney = (valueNum: number): string => {
    return valueNum.toLocaleString('pt-BR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  };

  // =========================
  // AUXILIARES DE CATEGORIA
  // =========================
  const normalizeText = (value: string) => {
    return value
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
  };

  const getDefaultCategoryForType = (
    selectedType: 'income' | 'outcome',
    categories: Category[]
  ) => {
    if (selectedType === 'income') {
      return (
        categories.find(
          category =>
            category.type === 'income' &&
            normalizeText(category.name) === 'receita'
        )?.name || 'Receita'
      );
    }

    return (
      categories.find(
        category =>
          category.type === 'outcome' &&
          normalizeText(category.name) === 'outros'
      )?.name ||
      categories.find(
        category => category.type === 'outcome'
      )?.name ||
      'Outros'
    );
  };

  const getCategoriesByType = () => {
    return categoryHistory.filter(
      category =>
        category.is_active &&
        category.type === type
    );
  };

  const findCategorySelection = (
    categoryName: string,
    categoryType: Transaction['type'],
    categoryId?: string
  ) => {
    if (!categoryName.trim()) return undefined;
    const matches = categoryHistory.filter(category =>
      category.is_active && category.type === categoryType && category.name === categoryName &&
      (categoryId === undefined || category.id === categoryId)
    );
    return matches.length === 1 ? matches[0] : undefined;
  };
  const selectedCategory = editingTransaction?.category_id === null && manualCategoryRef.current === null
    ? undefined : findCategorySelection(selectedCategoryName, type, selectedCategoryId);
  const hasValidSelectedCategory = Boolean(selectedCategory);
  const hasValidManualCategory = hasValidSelectedCategory && manualCategoryRef.current === selectedCategoryName;
  const receiptCategoryPending = hasReceiptToReview && !editingTransaction && !hasValidSelectedCategory;

  const handleChangeType = (
    selectedType: 'income' | 'outcome'
  ) => {
    receiptFormRevisionRef.current += 1;
    receiptCategoryOverrideRef.current = null;
    automaticCategoryRef.current = null;
    if (manualCategoryRef.current !== null) manualCategoryRef.current = '';
    setType(selectedType);

    setSelectedCategoryName('');
    setSelectedCategoryId(undefined);

    setCategorySuggestion(null);
  };

  const applySuggestedCategory = () => {
    if (categorySuggestion?.category && findCategorySelection(categorySuggestion.category.name, type, categorySuggestion.category.id)) {
      receiptFormRevisionRef.current += 1;
      manualCategoryRef.current = categorySuggestion.category.name;
      automaticCategoryRef.current = null;
      setSelectedCategoryName(
        categorySuggestion.category.name
      );
      setSelectedCategoryId(categorySuggestion.category.id);
    }
  };

  const isFixedTransaction = (
    transaction?: Transaction | null
  ) => {
    if (!transaction) {
      return false;
    }

    if (transaction.is_fixed) {
      return true;
    }

    return [
      'Salário Mensal',
      'Moradia',
      'Transporte',
      'Alimentação'
    ].includes(transaction.description);
  };

  const handleChangeEditMode = (
    mode: 'replace' | 'add'
  ) => {
    setEditMode(mode);

    if (!editingTransaction) {
      return;
    }

    if (mode === 'add') {
      setAmount('');
      return;
    }

    setAmount(
      floatToMoney(editingTransaction.amount)
    );
  };
  
  const handleSelectCategory = (category: Category) => {
    clearFieldError('category');
    receiptFormRevisionRef.current += 1;
    const currentCategoryName = manualCategoryRef.current ?? selectedCategoryName;
    const wasSelected = currentCategoryName === category.name && selectedCategory?.id === category.id;
    const nextCategoryName = wasSelected ? '' : category.name;
    manualCategoryRef.current = nextCategoryName;
    automaticCategoryRef.current = null;
    setSelectedCategoryName(nextCategoryName);
    setSelectedCategoryId(wasSelected ? undefined : category.id);
  };

  // =========================
  // CARREGAR DADOS
  // =========================
  const loadData = useCallback(async () => {

    if (!user?.uid) return;

    try {

      const [data, categories] =
        await Promise.all([
          transactionService.listAll(user.uid),
          categoryService.listAll(user.uid, { includeArchived: true })
        ]);

      if (auth.currentUser?.uid !== user.uid) return;
      const resolveCategory = createCategoryResolver(categories);
      setTransactions(data.map(transaction => {
        if (transaction.category_snapshot) return transaction;
        const category = resolveCategory(transaction);
        return category ? {
          ...transaction,
          category_id: transaction.category_id ?? category.id,
          category_snapshot: { color: category.color, icon: category.icon }
        } : transaction;
      }));
      setCategoryHistory(categories);
      setLoadErrorOwner(undefined);

    } catch (error) {
      if (auth.currentUser?.uid === user.uid) setLoadErrorOwner(user.uid);

      console.error(
        'Erro ao carregar lista:',
        error
      );

    }
  }, [user?.uid]);

  const applyReceiptAnalysis = (result: ReceiptAnalysisResult): boolean => {
    if (
      !receiptFormOpenRef.current || receiptFormSession !== receiptFormSessionRef.current ||
      !modalVisible || editingTransaction || savingRef.current
    ) {
      return false;
    }
    const patch = prepareReceiptFormPatch(
      result, { type, category: selectedCategoryName }, categoryHistory
    );
    if (Object.keys(patch).length === 0) return false;

    if (manualCategoryRef.current !== null) {
      const manualCategory = manualCategoryRef.current;
      patch.category = findCategorySelection(manualCategory, patch.type ?? type, selectedCategoryId) ? manualCategory : '';
      // Não restaurar uma escolha que ficou incompatível após mudar o tipo.
      manualCategoryRef.current = patch.category;
    }

    // A sugestão automática não deve substituir a categoria durante a importação.
    // Uma edição manual da descrição ou tipo devolve o controle ao efeito original.
    receiptCategoryOverrideRef.current = {
      description: patch.description ?? description,
      type: patch.type ?? type
    };
    if (patch.description !== undefined) setDescription(patch.description);
    if (patch.amount !== undefined) setAmount(floatToMoney(patch.amount));
    if (patch.type !== undefined) setType(patch.type);
    if (patch.category !== undefined) {
      automaticCategoryRef.current = null;
      setSelectedCategoryName(patch.category);
      if (!patch.category || manualCategoryRef.current === null) setSelectedCategoryId(undefined);
    }
    setCategorySuggestion(null);
    setHasReceiptToReview(true);
    return true;
  };

  // =========================
  // EFFECT: CARREGAR DADOS
  // =========================
  useFocusEffect(useCallback(() => { loadData(); }, [loadData]));


  // =========================
  // EFFECT: SUGESTÃO DE CATEGORIA
  // =========================
  useEffect(() => {
    if (editingTransaction || !modalVisible || !receiptFormOpenRef.current ||
      receiptFormSession !== receiptFormSessionRef.current) {
      return;
    }

    const imported = receiptCategoryOverrideRef.current;
    if (imported?.description === description && imported.type === type) return;
    receiptCategoryOverrideRef.current = null;

    const suggestion =
      categorySuggestionService.suggestCategory({
        description,
        type,
        categories: categoryHistory
      });

    setCategorySuggestion(suggestion);

    const canApplyAutomaticCategory = () => manualCategoryRef.current === null &&
      receiptFormOpenRef.current && receiptFormSession === receiptFormSessionRef.current;
    if (!canApplyAutomaticCategory()) return;

    if (
      suggestion?.category &&
      suggestion.shouldAutoSelect &&
      findCategorySelection(suggestion.category.name, type)
    ) {
      const categoryName = suggestion.category.name;
      automaticCategoryRef.current = categoryName;
      setSelectedCategoryName(current => canApplyAutomaticCategory() && automaticCategoryRef.current === categoryName
        ? categoryName : current);
    } else {
      const previousAutomaticCategory = automaticCategoryRef.current;
      automaticCategoryRef.current = null;
      if (previousAutomaticCategory !== null) {
        // Limpar apenas a seleção que este efeito aplicou; preservar escolhas manuais/importadas.
        setSelectedCategoryName(current => canApplyAutomaticCategory() && automaticCategoryRef.current === null &&
          current === previousAutomaticCategory ? '' : current);
      }
    }
  }, [
    description,
    type,
    categoryHistory,
    editingTransaction,
    modalVisible,
    receiptFormSession
  ]);

  // =========================
  // BOTÃO VOLTAR ANDROID
  // =========================
  useEffect(() => {

    const backAction = () => {

      if (modalVisible) {

        closeModal();

        return true;
      }

      return false;
    };

    const backHandler =
      BackHandler.addEventListener(
        'hardwareBackPress',
        backAction
      );

    return () => backHandler.remove();

  }, [modalVisible, categoryHistory]);

  // =========================
  // ABRIR MODAL PARA EDITAR
  // =========================
    const handleEdit = (
      transaction: Transaction
    ) => {
      setFieldError(undefined);
      receiptFormOpenRef.current = false;
      receiptFormSessionRef.current += 1;
      receiptCategoryOverrideRef.current = null;
      manualCategoryRef.current = null;
      automaticCategoryRef.current = null;
      const fixedTransaction =
        isFixedTransaction(transaction);

      setEditingTransaction(transaction);
      setHasReceiptToReview(false);

      setDescription(
        transaction.description
      );

      setType(transaction.type);

      setSelectedCategoryName(
        transaction.category
      );
      setSelectedCategoryId(transaction.category_id ?? undefined);

      setCategorySuggestion(null);

      if (fixedTransaction) {
        setEditMode('add');
        setAmount('');
      } else {
        setEditMode('replace');

        setAmount(
          floatToMoney(transaction.amount)
        );
      }

      setModalVisible(true);
    };

  // =========================
  // EXCLUIR
  // =========================
  const handleDelete = async (
    id: string
  ) => {

    feedback.confirm(
      'Excluir Lançamento',
      'Deseja realmente apagar este registro?',
      [
        {
          text: 'Cancelar',
          style: 'cancel'
        },

        {
          text: 'Excluir',
          style: 'destructive',

          onPress: async () => {

            try {

              await transactionService.remove(id);

              loadData();
              feedback.success('Lançamento excluído');

            } catch {

              feedback.error(
                'Erro',
                'Não foi possível excluir.'
              );

            }
          }
        }
      ]
    );
  };

  // =========================
  // SALVAR
  // =========================
const handleSave = async () => {
  if (savingRef.current) return;
  if (!amount) {
    setFieldError({ field: 'amount', message: 'Preencha o valor.' });
    return;
  }

  if (!editingTransaction && !description.trim()) {
    setFieldError({ field: 'description', message: 'Preencha a descrição.' });
    return;
  }

  if (!user?.uid) {
    feedback.error(
      'Erro',
      'Usuário não autenticado.'
    );

    return;
  }

  savingRef.current = true;
  setIsSaving(true);
  try {
    let confirmedDate: Date | null = null;
    const parsedAmount = moneyToFloat(amount);

    if (isNaN(parsedAmount) || parsedAmount <= 0) {
      setFieldError({ field: 'amount', message: 'Insira um valor válido maior que zero.' });
      return;
    }

    if (
      editingTransaction &&
      editingTransaction.id
    ) {
      const fixedTransaction =
        isFixedTransaction(editingTransaction);

      if (fixedTransaction) {
        const amountToSave =
          editMode === 'add'
            ? Number(editingTransaction.amount || 0) + parsedAmount
            : parsedAmount;

        await transactionService.updateAmount(
          editingTransaction.id,
          amountToSave
        );
      } else {
        const keepsHistoricalCategory = editingTransaction.category_id !== undefined &&
          selectedCategoryName === editingTransaction.category && manualCategoryRef.current === null;
        if (!selectedCategory && !keepsHistoricalCategory) {
          setFieldError({ field: 'category', message: 'Selecione uma categoria válida e ativa para este tipo de lançamento antes de salvar.' });

          return;
        }

        await transactionService.update(
          editingTransaction.id,
          {
            amount: parsedAmount,
            ...(!keepsHistoricalCategory && {
              category: selectedCategoryName,
              ...(selectedCategoryId && { category_id: selectedCategoryId })
            })
          }
        );
      }
    } else {
      if (!selectedCategory) {
        setFieldError({ field: 'category', message: 'Selecione uma categoria válida e ativa para este tipo de lançamento antes de salvar.' });

        return;
      }

      const selectedDate = parseDateInput(dateInput);
      if (!selectedDate) {
        setFieldError({ field: 'date', message: 'Informe uma data válida no formato DD/MM/AAAA.' });
        return;
      }

      await transactionService.add(
        user.uid,
        {
          description: description.trim(),
          amount: parsedAmount,
          type,
          category: selectedCategoryName,
          ...(selectedCategory.id && { category_id: selectedCategory.id })
        },
        selectedDate
      );
      confirmedDate = selectedDate;
    }

    setDescription('');

    setAmount('');

    setType('outcome');

    setSelectedCategoryName('');
    setSelectedCategoryId(undefined);

    setCategorySuggestion(null);

    setEditingTransaction(null);

    setEditMode('replace');

    setModalVisible(false);
    setHasReceiptToReview(false);
    receiptFormOpenRef.current = false;
    receiptFormSessionRef.current += 1;
    receiptCategoryOverrideRef.current = null;
    manualCategoryRef.current = null;
    automaticCategoryRef.current = null;

    loadData();

    feedback.success('Lançamento salvo', confirmedDate ? `Data do lançamento · ${formatLocalDate(confirmedDate)}` : undefined);
  } catch (error) {
    console.error(error);

    feedback.error(
      'Erro',
      'Não foi possível salvar.'
    );
  } finally {
    savingRef.current = false;
    setIsSaving(false);
  }
};

  // =========================
  // FECHAR MODAL
  // =========================
  const closeModal = () => {
    setHasReceiptToReview(false);
    receiptFormOpenRef.current = false;
    receiptFormSessionRef.current += 1;
    receiptCategoryOverrideRef.current = null;
    manualCategoryRef.current = null;
    automaticCategoryRef.current = null;

    setModalVisible(false);

    setEditingTransaction(null);

    setDescription('');

    setAmount('');

    setType('outcome');

    setSelectedCategoryName('');
    setSelectedCategoryId(undefined);

    setCategorySuggestion(null);

    setEditMode('replace');
  };

  // =========================
  // ÍCONES
  // =========================
  const getIcon = (
    item: Transaction
  ) => {

    if (item.category_snapshot?.icon) return item.category_snapshot.icon;

    if (item.type === 'income')
      return 'briefcase-outline';

    const category =
      normalizeText(item.category || '');

    const desc =
      normalizeText(item.description || '');

    if (
      category.includes('moradia') ||
      desc.includes('moradia')
    )
      return 'home-outline';

    if (
      category.includes('transporte') ||
      desc.includes('transporte') ||
      desc.includes('uber') ||
      desc.includes('gasolina')
    )
      return 'car-outline';

    if (
      category.includes('alimentacao') ||
      desc.includes('ifood') ||
      desc.includes('pizza') ||
      desc.includes('restaurante')
    )
      return 'food';

    if (
      category.includes('compras') ||
      desc.includes('mercado') ||
      desc.includes('supermercado') ||
      desc.includes('amazon') ||
      desc.includes('shopee')
    )
      return 'cart-outline';

    if (
      category.includes('saude') ||
      desc.includes('farmacia') ||
      desc.includes('consulta')
    )
      return 'medical-bag';

    if (
      category.includes('lazer') ||
      desc.includes('netflix') ||
      desc.includes('spotify')
    )
      return 'theater';

    if (
      category.includes('educacao') ||
      desc.includes('faculdade') ||
      desc.includes('curso')
    )
      return 'book-open-variant';

    return 'cash-multiple';
  };

  // =========================
  // RENDER
  // =========================
  return (

    <SafeAreaView style={styles.container}>

      {/* HEADER */}
      <View style={styles.header}>

        <Text style={styles.headerTitle}>
          Lançamentos
        </Text>

        <TouchableOpacity
          style={styles.addButton}
          onPress={() => {
            setFieldError(undefined);
            receiptFormOpenRef.current = true;
            receiptFormSessionRef.current += 1;
            receiptCategoryOverrideRef.current = null;
            manualCategoryRef.current = null;
            automaticCategoryRef.current = null;

            setEditingTransaction(null);
            setHasReceiptToReview(false);

            setDescription('');

            setAmount('');

            setDateInput(formatLocalDate(new Date()));

            setType('outcome');

            setSelectedCategoryName('');
            setSelectedCategoryId(undefined);

            setCategorySuggestion(null);

            setEditMode('replace');

            setModalVisible(true);
          }}
        >

          <MaterialCommunityIcons
            name="plus"
            size={24}
            color="#FFF"
          />

        </TouchableOpacity>

      </View>

      {/* LISTA */}
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={
          styles.scrollContent
        }
      >

        {loadErrorOwner && loadErrorOwner === user?.uid && (
          <FeedbackNotice tone="error" title="Falha ao atualizar os lançamentos">
            Não foi possível carregar a lista. Abra a tela novamente para tentar outra vez.
          </FeedbackNotice>
        )}

        {transactions.map((item) => {
          const transactionDate = getTransactionDate(item);
          const isSeeder = [
            'Salário Mensal',
            'Moradia',
            'Transporte',
            'Alimentação'
          ].includes(item.description);

          return (

            <TouchableOpacity
              key={item.id}
              style={styles.itemContainer}
              onPress={() => handleEdit(item)}
              activeOpacity={0.8}
            >

              {/* ÍCONE */}
              <View style={styles.iconBox}>

                <MaterialCommunityIcons
                  name={getIcon(item) as any}
                  size={24}
                  color={item.category_snapshot?.color || '#555'}
                />

              </View>

              {/* INFO */}
              <View style={styles.infoBox}>

                <Text style={styles.itemTitle}>
                  {item.description}
                </Text>

                <Text style={styles.itemSubtitle}>
                  {isSeeder
                    ? 'Categoria fixa'
                    : item.category}
                </Text>

                {transactionDate && (
                  <Text style={styles.itemDate}>
                    {formatLocalDate(transactionDate)}
                  </Text>
                )}

              </View>

              {/* VALOR */}
              <View
                style={
                  styles.valueAndDeleteContainer
                }
              >

                <Text
                  style={[
                    styles.itemValue,
                    {
                      color:
                        item.type === 'outcome'
                          ? '#A04444'
                          : '#27AE60'
                    }
                  ]}
                >

                  {item.type === 'outcome'
                    ? '-'
                    : '+'}

                  {' '}R$ {' '}

                  {item.amount
                    .toFixed(2)
                    .replace('.', ',')}

                </Text>

                {!isSeeder &&
                  item.id && (

                    <TouchableOpacity
                      style={styles.deleteButton}
                      onPress={() =>
                        handleDelete(item.id!)
                      }
                    >

                      <MaterialCommunityIcons
                        name="trash-can-outline"
                        size={18}
                        color="#D0D3D4"
                      />

                    </TouchableOpacity>

                  )}

              </View>

            </TouchableOpacity>
          );
        })}

        <View style={{ height: 30 }} />

      </ScrollView>

      {/* MODAL */}
      <Modal
        animationType="slide"
        transparent={true}
        visible={modalVisible}
        onRequestClose={closeModal}
      >

        <KeyboardAvoidingView
          behavior={
            Platform.OS === 'ios'
              ? 'padding'
              : 'height'
          }
          style={{ flex: 1 }}
        >

          <TouchableWithoutFeedback
            onPress={Keyboard.dismiss}
          >

            <View style={styles.modalOverlay}>

              <ScrollView
                style={styles.modalScroll}
                contentContainerStyle={styles.modalContent}
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}
              >

                <View style={styles.modalHandle} />

                <Text style={styles.modalTitle}>

                  {editingTransaction
                    ? 'Editar Lançamento'
                    : 'Novo Lançamento'}

                </Text>

                {modalVisible && !editingTransaction && (
                  <ReceiptImportSection
                    categories={categoryHistory.filter(category => category.is_active)}
                    onApply={applyReceiptAnalysis}
                    getFormRevision={() => receiptFormRevisionRef.current}
                    disabled={isSaving}
                  />
                )}

                {/* TIPO */}
                {!editingTransaction && (

                  <View
                    style={styles.typeContainer}
                  >

                    <TouchableOpacity
                      style={[
                        styles.typeButton,
                        type === 'income' &&
                        styles.typeButtonInActive
                      ]}
                      onPress={() =>
                        handleChangeType('income')
                      }
                    >

                      <Text
                        style={[
                          styles.typeButtonText,
                          type === 'income' &&
                          { color: '#FFF' }
                        ]}
                      >
                        ↑ Entrada
                      </Text>

                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[
                        styles.typeButton,
                        type === 'outcome' &&
                        styles.typeButtonOutActive
                      ]}
                      onPress={() =>
                        handleChangeType('outcome')
                      }
                    >

                      <Text
                        style={[
                          styles.typeButtonText,
                          type === 'outcome' &&
                          { color: '#FFF' }
                        ]}
                      >
                        ↓ Saída
                      </Text>

                    </TouchableOpacity>

                  </View>

                )}

                {/* VALOR */}
{editingTransaction &&
  isFixedTransaction(editingTransaction) && (

    <View style={styles.currentAmountBox}>
      <Text style={styles.currentAmountLabel}>
        Valor atual
      </Text>

      <Text style={styles.currentAmountValue}>
        R$ {editingTransaction.amount
          .toFixed(2)
          .replace('.', ',')}
      </Text>
    </View>
  )}

{editingTransaction &&
  isFixedTransaction(editingTransaction) && (

    <View style={styles.editModeContainer}>
      <Text style={styles.inputLabel}>
        Como deseja salvar?
      </Text>

      <View style={styles.editModeButtons}>
        <TouchableOpacity
          style={[
            styles.editModeButton,
            editMode === 'add' &&
            styles.editModeButtonActive
          ]}
          onPress={() =>
            handleChangeEditMode('add')
          }
        >
          <MaterialCommunityIcons
            name="plus-circle-outline"
            size={18}
            color={
              editMode === 'add'
                ? '#FFF'
                : '#1B365D'
            }
          />

          <Text
            style={[
              styles.editModeButtonText,
              editMode === 'add' &&
              styles.editModeButtonTextActive
            ]}
          >
            Adicionar
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[
            styles.editModeButton,
            editMode === 'replace' &&
            styles.editModeButtonActive
          ]}
          onPress={() =>
            handleChangeEditMode('replace')
          }
        >
          <MaterialCommunityIcons
            name="pencil-outline"
            size={18}
            color={
              editMode === 'replace'
                ? '#FFF'
                : '#1B365D'
            }
          />

          <Text
            style={[
              styles.editModeButtonText,
              editMode === 'replace' &&
              styles.editModeButtonTextActive
            ]}
          >
            Substituir
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  )}

<Text style={styles.inputLabel}>
  {editingTransaction &&
    isFixedTransaction(editingTransaction)
      ? editMode === 'add'
        ? 'Valor a adicionar (R$)'
        : 'Novo valor total (R$)'
      : 'Valor (R$)'}
</Text>

<TextInput
  style={styles.input}
  placeholder="0,00"
  keyboardType="numeric"
  value={amount}
  onChangeText={(text) => {
    clearFieldError('amount');
    receiptFormRevisionRef.current += 1;
    const formatted = formatMoney(text);
    setAmount(formatted);
  }}
/>
<FieldError message={fieldError?.field === 'amount' ? fieldError.message : undefined} />

                {/* DESCRIÇÃO */}
                {!editingTransaction && (

                  <>
                    <Text style={styles.inputLabel}>Data do lançamento</Text>
                    <TextInput
                      style={styles.input}
                      accessibilityLabel="Data do lançamento"
                      placeholder="DD/MM/AAAA"
                      keyboardType="number-pad"
                      maxLength={10}
                      value={dateInput}
                      onChangeText={value => {
                        clearFieldError('date');
                        setDateInput(formatDateInput(value));
                      }}
                    />
                    <FieldError message={fieldError?.field === 'date' ? fieldError.message : undefined} />

                    <Text
                      style={styles.inputLabel}
                    >
                      Descrição
                    </Text>

                    <TextInput
                      style={styles.input}
                      placeholder="Ex: Netflix"
                      value={description}
                      onChangeText={(text) => {
                        clearFieldError('description');
                        receiptFormRevisionRef.current += 1;
                        receiptCategoryOverrideRef.current = null;
                        setDescription(text);
                      }}
                    />
                    <FieldError message={fieldError?.field === 'description' ? fieldError.message : undefined} />

                    {categorySuggestion &&
                      description.trim() !== '' &&
                      !hasValidManualCategory &&
                      (categorySuggestion.category || !hasValidSelectedCategory) && (

                        <View>
                          <FeedbackNotice tone={categorySuggestion.requiresConfirmation ? 'warning' : 'info'}>
                            {categorySuggestion.message}
                          </FeedbackNotice>
                          {categorySuggestion.category && categorySuggestion.requiresConfirmation && (
                            <TouchableOpacity style={styles.useSuggestionButton} onPress={applySuggestedCategory}>
                              <Text style={styles.useSuggestionText}>Usar {categorySuggestion.category.name}</Text>
                            </TouchableOpacity>
                          )}
                        </View>
                      )}
                  </>

                )}

                {/* CATEGORIA */}
                {(!editingTransaction ||
                  !isFixedTransaction(editingTransaction)) && (

                  <View
                    testID="transaction-category-section"
                    style={receiptCategoryPending ? styles.categorySectionPending : undefined}
                  >
                    <Text style={styles.inputLabel}>
                      Categoria
                    </Text>
                    <FieldError message={fieldError?.field === 'category' ? fieldError.message : undefined} />

                    {receiptCategoryPending && (
                      <FeedbackNotice testID="receipt-category-warning" tone="warning">
                        Não foi possível identificar automaticamente uma categoria para este lançamento. Selecione uma categoria antes de salvar.
                      </FeedbackNotice>
                    )}

                    {editingTransaction && !selectedCategory && manualCategoryRef.current === null && (
                      <Text style={styles.categoryPendingMessage}>
                        Categoria registrada: {editingTransaction.category}
                      </Text>
                    )}

                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      style={styles.categoryScroll}
                    >

                      {getCategoriesByType().map((category) => {

                        const isSelected =
                          selectedCategory === category;

                        return (

                          <TouchableOpacity
                            key={category.id || category.name}
                            style={[
                              styles.categoryChip,
                              isSelected && {
                                backgroundColor: category.color,
                                borderColor: category.color
                              }
                            ]}
                            onPress={() =>
                              handleSelectCategory(category)
                            }
                          >

                            <MaterialCommunityIcons
                              name={category.icon as any}
                              size={16}
                              color={
                                isSelected
                                  ? '#FFF'
                                  : category.color
                              }
                            />

                            <Text
                              style={[
                                styles.categoryChipText,
                                isSelected &&
                                styles.categoryChipTextActive
                              ]}
                            >
                              {category.name}
                            </Text>

                          </TouchableOpacity>
                        );
                      })}

                    </ScrollView>
                  </View>
                )}

                {/* FOOTER */}
                <View style={styles.modalFooter}>

                  <TouchableOpacity
                    style={styles.cancelButton}
                    onPress={closeModal}
                  >

                    <Text
                      style={
                        styles.cancelButtonText
                      }
                    >
                      Cancelar
                    </Text>

                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.saveButton}
                    onPress={handleSave}
                    disabled={isSaving}
                    accessibilityState={{ disabled: isSaving }}
                  >

                    <Text
                      style={
                        styles.saveButtonText
                      }
                    >
                      Salvar
                    </Text>

                  </TouchableOpacity>

                </View>

              </ScrollView>

            </View>

          </TouchableWithoutFeedback>

        </KeyboardAvoidingView>

      </Modal>

    </SafeAreaView>
  );
}

const styles = StyleSheet.create({

  container: {
    flex: 1,
    backgroundColor: '#F8F9FA'
  },

  header: {
    backgroundColor: '#1B365D',
    height: 70,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 10
  },

  headerTitle: {
    color: '#FFF',
    fontSize: 20,
    fontWeight: 'bold'
  },

  addButton: {
    backgroundColor:
      'rgba(255,255,255,0.1)',
    width: 40,
    height: 40,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center'
  },


  scrollContent: {
    paddingHorizontal: 20,
    paddingTop: 10
  },

  itemContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 15,
    borderBottomWidth: 1,
    borderBottomColor: '#F0F2F5'
  },

  iconBox: {
    width: 50,
    height: 50,
    borderRadius: 12,
    backgroundColor: '#F0F9F4',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 15
  },

  infoBox: {
    flex: 1
  },

  itemTitle: {
    fontSize: 16,
    fontWeight: 'bold',
    color: '#1B365D'
  },

  itemSubtitle: {
    fontSize: 13,
    color: '#95A5A6',
    marginTop: 2
  },
  itemDate: {
    color: '#64748B',
    fontSize: 12,
    marginTop: 3
  },

  valueAndDeleteContainer: {
    flexDirection: 'row',
    alignItems: 'center'
  },

  itemValue: {
    fontSize: 16,
    fontWeight: 'bold'
  },

  deleteButton: {
    marginLeft: 10,
    padding: 5
  },

  modalOverlay: {
    flex: 1,
    backgroundColor:
      'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end'
  },

  modalContent: {
    backgroundColor: '#FFF',
    borderTopLeftRadius: 30,
    borderTopRightRadius: 30,
    padding: 25
  },

  modalScroll: {
    maxHeight: '90%',
    flexGrow: 0,
    backgroundColor: '#FFF',
    borderTopLeftRadius: 30,
    borderTopRightRadius: 30
  },

  modalHandle: {
    width: 40,
    height: 5,
    backgroundColor: '#E0E0E0',
    borderRadius: 10,
    alignSelf: 'center',
    marginBottom: 20
  },

  modalTitle: {
    fontSize: 22,
    fontWeight: 'bold',
    color: '#1B365D',
    marginBottom: 20
  },

  typeContainer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 20
  },

  typeButton: {
    flex: 0.48,
    padding: 15,
    borderRadius: 12,
    backgroundColor: '#F0F2F5',
    alignItems: 'center'
  },

  typeButtonInActive: {
    backgroundColor: '#1B365D'
  },

  typeButtonOutActive: {
    backgroundColor: '#E74C3C'
  },

  typeButtonText: {
    fontWeight: 'bold',
    color: '#7F8C8D'
  },

  inputLabel: {
    fontSize: 14,
    fontWeight: 'bold',
    color: '#1B365D',
    marginBottom: 8
  },

  input: {
    backgroundColor: '#F8F9FA',
    borderWidth: 1,
    borderColor: '#E0E0E0',
    borderRadius: 12,
    padding: 15,
    marginBottom: 20,
    fontSize: 16
  },

  useSuggestionButton: {
    marginBottom: 12,
    alignSelf: 'flex-start',
    backgroundColor: '#1B365D',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10
  },

  useSuggestionText: {
    color: '#FFF',
    fontSize: 12,
    fontWeight: 'bold'
  },

  categorySectionPending: {
    borderWidth: 2,
    borderColor: '#B45309',
    backgroundColor: '#FFFBEB',
    borderRadius: 12,
    padding: 12,
    marginBottom: 16
  },

  categoryPendingMessage: {
    color: '#92400E',
    fontSize: 13,
    marginBottom: 12
  },

  categoryScroll: {
    marginBottom: 20
  },

  categoryChip: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#DDE3EA',
    backgroundColor: '#F8F9FA',
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 14,
    marginRight: 8
  },

  categoryChipText: {
    color: '#1B365D',
    fontSize: 13,
    fontWeight: 'bold',
    marginLeft: 6
  },

  categoryChipTextActive: {
    color: '#FFF'
  },

  modalFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between'
  },

  cancelButton: {
    flex: 0.48,
    padding: 15,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#1B365D',
    alignItems: 'center'
  },

  cancelButtonText: {
    color: '#1B365D',
    fontWeight: 'bold'
  },

  saveButton: {
    flex: 0.48,
    padding: 15,
    borderRadius: 12,
    backgroundColor: '#27AE60',
    alignItems: 'center'
  },

  saveButtonText: {
    color: '#FFF',
    fontWeight: 'bold'
  },

  currentAmountBox: {
  backgroundColor: '#F4F6F8',
  borderRadius: 14,
  padding: 14,
  marginBottom: 16
},

currentAmountLabel: {
  color: '#7F8C8D',
  fontSize: 13,
  marginBottom: 4
},

currentAmountValue: {
  color: '#1B365D',
  fontSize: 20,
  fontWeight: 'bold'
},

editModeContainer: {
  marginBottom: 16
},

editModeButtons: {
  flexDirection: 'row',
  gap: 10
},

editModeButton: {
  flex: 1,
  backgroundColor: '#F4F6F8',
  borderWidth: 1,
  borderColor: '#DDE3EA',
  borderRadius: 14,
  paddingVertical: 12,
  alignItems: 'center',
  justifyContent: 'center',
  flexDirection: 'row'
},

editModeButtonActive: {
  backgroundColor: '#1B365D',
  borderColor: '#1B365D'
},

editModeButtonText: {
  color: '#1B365D',
  fontWeight: 'bold',
  marginLeft: 6
},

editModeButtonTextActive: {
  color: '#FFF'
}

});
