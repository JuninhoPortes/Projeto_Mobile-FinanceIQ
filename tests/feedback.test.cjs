const assert = require('node:assert/strict');
const test = require('node:test');
const { createHookRuntime, find, loadTypeScript, native, text } = require('./helpers/receiptTestRuntime.cjs');

const createStore = () => loadTypeScript('src/components/feedback/feedbackStore.ts');
const tick = () => new Promise(resolve => setImmediate(resolve));

function createHost({ screenReader = false } = {}) {
  const state = createStore();
  const runtime = createHookRuntime();
  const events = new Map();
  const timers = new Map();
  let id = 0;
  const components = loadTypeScript('src/components/feedback/Feedback.tsx', {
    react: { ...runtime.react, useLayoutEffect: runtime.react.useEffect,
      useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot() },
    'react-native': {
      ...native,
      Keyboard: { isVisible: () => false, dismiss() {}, addListener(event, callback) {
        events.set(event, callback);
        return { remove: () => events.delete(event) };
      } },
      AccessibilityInfo: {
        getRecommendedTimeoutMillis: async duration => duration + 4000,
        isScreenReaderEnabled: async () => screenReader,
        announceForAccessibility() {}
      }
    },
    '@expo/vector-icons': { MaterialCommunityIcons: 'Icon' },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 20, bottom: 27, left: 0, right: 0 }) },
    './feedbackStore': state
  }, {
    setTimeout: (callback, delay) => { timers.set(++id, { callback, delay }); return id; },
    clearTimeout: timer => timers.delete(timer)
  });
  return { ...state, runtime, components, events, timers };
}

test('snackbar único deduplica mensagens e um timeout antigo não fecha a mensagem atual', () => {
  const { feedback, feedbackStore } = createStore();
  feedback.success('Salvo', 'Data informada');
  const first = feedbackStore.getSnapshot().snackbar;
  feedback.success('Salvo', 'Data informada');
  assert.equal(feedbackStore.getSnapshot().snackbar, first);
  feedback.info('Exportação cancelada');
  const current = feedbackStore.getSnapshot().snackbar;
  assert.notEqual(current, first);
  feedbackStore.dismissSnackbar(first);
  assert.equal(feedbackStore.getSnapshot().snackbar, current);
});

test('snackbar respeita teclado, modal e tempo do Android e permite fechar manualmente', async () => {
  const { feedback, feedbackStore, runtime, components, events, timers } = createHost();
  feedback.success('Lançamento salvo', 'Data do lançamento · 12/12/2026');
  runtime.mount(components.SnackbarHost, { active: true });
  assert.match(text(runtime.tree), /12\/12\/2026/);
  assert.equal(runtime.tree.props.style[1].paddingBottom, 27);
  await tick();
  assert.equal([...timers.values()][0].delay, 12000);
  events.get('keyboardDidShow')();
  runtime.render();
  assert.equal(runtime.tree, null);
  assert.equal(timers.size, 0);
  events.get('keyboardDidHide')();
  const removeModal = feedbackStore.registerModal(Symbol());
  runtime.render();
  assert.equal(runtime.tree, null);
  removeModal();
  runtime.render({ active: true, aboveTabBar: true });
  assert.equal(runtime.tree.props.style[1].paddingBottom, 8);
  find(runtime.tree, node => node.props?.accessibilityLabel === 'Fechar mensagem').props.onPress();
  runtime.render();
  assert.equal(runtime.tree, null);
  runtime.unmount();
});

test('leitor de tela mantém snackbar disponível para fechamento manual', async () => {
  const { feedback, runtime, components, timers } = createHost({ screenReader: true });
  feedback.success('Relatório salvo');
  runtime.mount(components.SnackbarHost, { active: true });
  await tick();
  assert.equal(timers.size, 0);
  assert.match(text(runtime.tree), /Relatório salvo/);
  runtime.unmount();
});

test('cancelamento no modal do formulário preserva a operação e confirmação é executada uma vez', () => {
  const { feedback, feedbackStore, runtime, components } = createHost();
  let operations = 0;
  let formCloses = 0;
  runtime.mount(components.FeedbackModal, { visible: true, onRequestClose: () => formCloses++ });
  const actions = [{ text: 'Cancelar', style: 'cancel' }, { text: 'Excluir', style: 'destructive', onPress: () => operations++ }];
  feedback.confirm('Excluir', 'Confirme a exclusão.', actions);
  runtime.render();
  assert.equal(components.FeedbackDialogHost(), null);
  runtime.tree.props.onRequestClose();
  assert.equal(operations, 0);
  assert.equal(formCloses, 0);
  feedback.confirm('Excluir', 'Confirme a exclusão.', actions);
  const [dialog] = feedbackStore.getSnapshot().dialogs;
  feedbackStore.chooseAction(dialog, actions[1]);
  feedbackStore.chooseAction(dialog, actions[1]);
  assert.equal(operations, 1);
  runtime.unmount();
});

test('erro importante exige ciência e sessão expirada descarta confirmações anteriores', () => {
  const { feedback, feedbackStore, components } = createHost();
  let acknowledged = false;
  feedback.error('Erro ao salvar', 'Tente novamente');
  const [error] = feedbackStore.getSnapshot().dialogs;
  components.FeedbackDialogHost().props.onRequestClose();
  assert.equal(feedbackStore.getSnapshot().dialogs[0], error);
  feedback.sessionExpired('Sessão expirada', 'Faça login novamente', () => { acknowledged = true; });
  const { dialogs } = feedbackStore.getSnapshot();
  assert.equal(dialogs.length, 1);
  assert.equal(dialogs[0].title, 'Sessão expirada');
  feedbackStore.chooseAction(dialogs[0], dialogs[0].actions[0]);
  assert.equal(acknowledged, true);
});
