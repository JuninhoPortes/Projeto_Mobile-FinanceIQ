type Action = {
  text: string;
  style?: 'cancel' | 'destructive' | 'default';
  onPress?: () => void | Promise<void>;
};

export type SnackbarMessage = { tone: 'success' | 'info'; title: string; message?: string };
export type DialogMessage = { tone: 'info' | 'error' | 'warning'; title: string; message: string; actions: Action[] };

const empty = {
  snackbar: null as SnackbarMessage | null,
  dialogs: [] as DialogMessage[],
  modalHosts: [] as symbol[]
};
let state = empty;
const listeners = new Set<() => void>();

function update(change: Partial<typeof state>) {
  state = { ...state, ...change };
  listeners.forEach(listener => listener());
}

function showSnackbar(tone: SnackbarMessage['tone'], title: string, message?: string) {
  const current = state.snackbar;
  if (current?.tone === tone && current.title === title && current.message === message) return;
  update({ snackbar: { tone, title, message } });
}

function showDialog(dialog: DialogMessage) {
  if (state.dialogs.some(item => item.title === dialog.title && item.message === dialog.message)) return;
  update({ dialogs: [...state.dialogs, dialog] });
}

function acknowledge(tone: DialogMessage['tone'], title: string, message: string, onPress?: Action['onPress']) {
  showDialog({ tone, title, message, actions: [{ text: 'OK', onPress }] });
}

export const feedback = {
  success: (title: string, message?: string) => showSnackbar('success', title, message),
  info: (title: string, message?: string) => showSnackbar('info', title, message),
  error: (title: string, message: string) => acknowledge('error', title, message),
  notice: (title: string, message: string) => acknowledge('info', title, message),
  confirm: (title: string, message: string, actions: Action[]) => showDialog({ tone: 'warning', title, message, actions }),
  clearMessages: () => update({ snackbar: null, dialogs: [] }),
  sessionExpired: (title: string, message: string, onPress: Action['onPress']) => {
    update({ snackbar: null, dialogs: [{ tone: 'info', title, message, actions: [{ text: 'OK', onPress }] }] });
  }
};

export const feedbackStore = {
  getSnapshot: () => state,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  dismissSnackbar: (message: SnackbarMessage) => {
    if (state.snackbar === message) update({ snackbar: null });
  },
  chooseAction: (dialog: DialogMessage, action: Action) => {
    if (dialog !== state.dialogs[0] || !dialog.actions.includes(action)) return;
    update({ dialogs: state.dialogs.slice(1) });
    return action.onPress?.();
  },
  registerModal: (id: symbol) => {
    update({ modalHosts: [...state.modalHosts, id] });
    return () => { update({ modalHosts: state.modalHosts.filter(host => host !== id) }); };
  }
};
