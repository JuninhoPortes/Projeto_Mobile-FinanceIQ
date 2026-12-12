import React, { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import {
  AccessibilityInfo, Keyboard, Modal, Platform, ScrollView, StyleSheet, Text, TouchableOpacity, View
} from 'react-native';
import type { ModalProps } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { feedbackStore } from './feedbackStore';
import type { DialogMessage } from './feedbackStore';

const colors = {
  info: { ink: '#1B365D', surface: '#EAF0F6', border: '#CBD9E7', icon: 'information-outline' },
  success: { ink: '#15663A', surface: '#F0F9F4', border: '#C5E6D2', icon: 'check-circle-outline' },
  warning: { ink: '#854600', surface: '#FEF0D9', border: '#F2D7AE', icon: 'alert-outline' },
  error: { ink: '#A52D2D', surface: '#FDEDEC', border: '#EEC6C3', icon: 'alert-circle-outline' }
} as const;

type Tone = keyof typeof colors;
const useFeedbackState = () => useSyncExternalStore(feedbackStore.subscribe, feedbackStore.getSnapshot, feedbackStore.getSnapshot);

export function FieldError({ message }: { message?: string }) {
  useEffect(() => {
    if (message && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(message);
  }, [message]);
  return message ? <Text accessibilityLiveRegion="polite" style={styles.fieldError}>{message}</Text> : null;
}

export function FeedbackNotice({ tone = 'info', title, children, testID }: {
  tone?: Tone; title?: string; children: React.ReactNode; testID?: string;
}) {
  const theme = colors[tone];
  return (
    <View style={[styles.notice, { backgroundColor: theme.surface, borderColor: theme.border }]}
      accessibilityLiveRegion="polite" testID={testID}>
      <MaterialCommunityIcons name={theme.icon} size={19} color={theme.ink} />
      <View style={styles.copy}>
        {title && <Text style={[styles.noticeTitle, { color: theme.ink }]}>{title}</Text>}
        <Text style={[styles.noticeText, { color: theme.ink }]}>{children}</Text>
      </View>
    </View>
  );
}

export function SnackbarHost({ active, aboveTabBar = false }: { active: boolean; aboveTabBar?: boolean }) {
  const { snackbar, dialogs, modalHosts } = useFeedbackState();
  const insets = useSafeAreaInsets();
  const [keyboardVisible, setKeyboardVisible] = useState(() => Keyboard.isVisible());
  const visible = active && !keyboardVisible && !dialogs.length && !modalHosts.length;

  useEffect(() => {
    if (!active) return;
    setKeyboardVisible(Keyboard.isVisible());
    const show = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', () => setKeyboardVisible(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboardVisible(false));
    return () => { show.remove(); hide.remove(); };
  }, [active]);

  useEffect(() => {
    if (!visible || !snackbar) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const baseDuration = Math.max(8000, Math.min(18000, (snackbar.title.length + (snackbar.message?.length ?? 0)) * 65));
    const duration = Platform.OS === 'android'
      ? AccessibilityInfo.getRecommendedTimeoutMillis(baseDuration).catch(() => baseDuration)
      : Promise.resolve(baseDuration);
    const reader = AccessibilityInfo.isScreenReaderEnabled().catch(() => false);
    Promise.all([duration, reader]).then(([milliseconds, screenReader]) => {
      if (!cancelled && !screenReader) timer = setTimeout(() => feedbackStore.dismissSnackbar(snackbar), milliseconds);
      if (!cancelled && screenReader && Platform.OS === 'ios') {
        AccessibilityInfo.announceForAccessibility([snackbar.title, snackbar.message].filter(Boolean).join('. '));
      }
    });
    return () => { cancelled = true; if (timer !== undefined) clearTimeout(timer); };
  }, [visible, snackbar]);

  if (!visible || !snackbar) return null;
  const theme = colors[snackbar.tone];
  return (
    <View pointerEvents="box-none" style={[styles.snackbarSlot, {
      paddingBottom: aboveTabBar ? 8 : Math.max(8, insets.bottom),
      paddingLeft: Math.max(16, insets.left), paddingRight: Math.max(16, insets.right)
    }]}>
      <View style={[styles.snackbar, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        <MaterialCommunityIcons name={theme.icon} size={23} color={theme.ink} />
        <View style={styles.copy} accessible accessibilityLiveRegion="polite"
          accessibilityLabel={[snackbar.title, snackbar.message].filter(Boolean).join('. ')}>
          <Text style={[styles.noticeTitle, { color: theme.ink }]}>{snackbar.title}</Text>
          {snackbar.message && <Text style={[styles.noticeText, { color: theme.ink }]}>{snackbar.message}</Text>}
        </View>
        <TouchableOpacity style={styles.close} accessibilityRole="button" accessibilityLabel="Fechar mensagem"
          onPress={() => feedbackStore.dismissSnackbar(snackbar)}>
          <MaterialCommunityIcons name="close" size={20} color={theme.ink} />
        </TouchableOpacity>
      </View>
    </View>
  );
}

const cancelDialog = (dialog: DialogMessage) => {
  const cancel = dialog.actions.find(action => action.style === 'cancel');
  if (cancel) feedbackStore.chooseAction(dialog, cancel);
};

function DialogContent({ dialog }: { dialog: DialogMessage }) {
  const insets = useSafeAreaInsets();
  const destructive = dialog.actions.some(action => action.style === 'destructive');
  const theme = colors[destructive ? 'error' : dialog.tone];
  useEffect(() => {
    Keyboard.dismiss();
    if (Platform.OS !== 'web') AccessibilityInfo.announceForAccessibility(`${dialog.title}. ${dialog.message}`);
  }, [dialog]);

  return (
    <View style={[styles.dialogOverlay, {
      paddingTop: Math.max(insets.top, 16), paddingBottom: Math.max(insets.bottom, 16),
      paddingLeft: Math.max(insets.left, 20), paddingRight: Math.max(insets.right, 20)
    }]} accessibilityViewIsModal>
      <View style={styles.dialog}>
        <ScrollView bounces={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.dialogContents}>
          <View style={[styles.dialogIcon, { backgroundColor: theme.surface }]}>
            <MaterialCommunityIcons name={theme.icon} size={25} color={theme.ink} />
          </View>
          <Text accessibilityRole="header" style={styles.dialogTitle}>{dialog.title}</Text>
          <Text style={styles.dialogMessage}>{dialog.message}</Text>
          <View style={styles.actions}>
            {dialog.actions.map(action => {
              const cancel = action.style === 'cancel';
              const backgroundColor = cancel ? '#EAF0F6' : action.style === 'destructive' ? '#A52D2D' : '#1B365D';
              return (
                <TouchableOpacity key={action.text} accessibilityRole="button" style={[styles.action, { backgroundColor }]}
                  onPress={() => feedbackStore.chooseAction(dialog, action)}>
                  <Text style={[styles.actionText, { color: cancel ? '#1B365D' : '#FFFFFF' }]}>{action.text}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </ScrollView>
      </View>
    </View>
  );
}

export function FeedbackDialogHost() {
  const { dialogs, modalHosts } = useFeedbackState();
  const dialog = dialogs[0];
  if (!dialog || modalHosts.length) return null;
  return (
    <Modal transparent animationType="fade" onRequestClose={() => cancelDialog(dialog)}>
      <DialogContent dialog={dialog} />
    </Modal>
  );
}

// O diálogo fica na mesma janela do formulário quando já existe um Modal nativo.
export function FeedbackModal({ children, visible = true, onRequestClose, ...props }: ModalProps) {
  const [id] = useState(() => Symbol());
  const { dialogs, modalHosts } = useFeedbackState();
  useLayoutEffect(() => {
    if (visible) return feedbackStore.registerModal(id);
  }, [id, visible]);

  const dialog = visible && modalHosts.at(-1) === id ? dialogs[0] : undefined;
  return (
    <Modal {...props} visible={visible} onRequestClose={event => {
      if (dialog) cancelDialog(dialog);
      else onRequestClose?.(event);
    }}>
      <View style={styles.modalLayer}>
        <View style={dialog ? styles.hidden : styles.modalLayer}>{children}</View>
        {dialog && <DialogContent dialog={dialog} />}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fieldError: { color: colors.error.ink, fontSize: 13, lineHeight: 18, marginTop: 2, marginBottom: 8 },
  notice: { flexDirection: 'row', alignItems: 'flex-start', gap: 9, padding: 12, marginVertical: 6, borderRadius: 12, borderWidth: 1 },
  noticeTitle: { fontSize: 15, fontWeight: '700' },
  noticeText: { fontSize: 13, marginTop: 2 },
  copy: { flex: 1 },
  snackbarSlot: { alignItems: 'center', backgroundColor: '#F8F9FA' },
  snackbar: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 12, paddingVertical: 5,
    paddingRight: 4, width: '100%', maxWidth: 520, borderRadius: 14, borderWidth: 1 },
  close: { width: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  dialogOverlay: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(18,32,51,0.55)' },
  dialog: { width: '100%', maxWidth: 420, maxHeight: '100%', backgroundColor: '#FFFFFF', borderRadius: 20, overflow: 'hidden' },
  dialogContents: { padding: 20 },
  dialogIcon: { width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center', marginBottom: 12 },
  dialogTitle: { color: '#1B365D', fontSize: 20, fontWeight: '700', marginBottom: 8 },
  dialogMessage: { color: '#475569', fontSize: 15, marginBottom: 18 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 8 },
  action: { paddingHorizontal: 14, paddingVertical: 10, minHeight: 44, minWidth: 76, maxWidth: '100%', borderRadius: 10,
    alignItems: 'center', justifyContent: 'center' },
  actionText: { fontSize: 14, fontWeight: '700', textAlign: 'center' },
  modalLayer: { flex: 1 },
  hidden: { display: 'none' }
});
