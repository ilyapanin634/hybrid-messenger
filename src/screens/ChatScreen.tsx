import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Alert,
  AppState,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { FlashList, type FlashListRef } from '@shopify/flash-list';
import { BlurView } from '@react-native-community/blur';
import EmojiPicker, { type EmojiType } from 'rn-emoji-keyboard';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useChatStore, type Message } from '../store/useChatStore';
import * as MessengerService from '../MessengerService';
import type { RootStackParamList } from '../navigation/types';
import MessageBubble from '../components/chat/MessageBubble';
import DateChip from '../components/chat/DateChip';
import { EyeIcon } from '../components/chat/HeaderIcons';
import {
  showAttachMenu,
  showMessageMenu,
  type AttachChoice,
} from '../components/chat/messageMenu';
import { deleteMedia, pickMedia } from '../services/MediaService';
import { stopPlayback } from '../services/VoicePlayer';
import {
  VoicePermissionError,
  cancelRecording,
  formatDuration,
  startRecording,
  stopRecording,
} from '../services/VoiceService';
import { buildChatItems, type ChatItem } from '../components/chat/chatItems';
import { useTheme, useThemedStyles } from '../theme/useTheme';
import { hapticLight } from '../services/Haptics';
import type { Palette } from '../theme/colors';
import PressableScale from '../components/PressableScale';

// Colors for the emoji picker's sheet, from the app palette.
const buildEmojiTheme = (c: Palette) => ({
  backdrop: c.overlay,
  knob: c.textSecondary,
  container: c.surface,
  header: c.text,
  skinTonesContainer: c.surfaceMuted,
  category: {
    icon: c.textSecondary,
    iconActive: c.primary,
    container: c.surface,
    containerActive: c.primarySoft,
  },
  search: {
    background: c.surfaceMuted,
    text: c.text,
    placeholder: c.textSecondary,
    icon: c.textSecondary,
  },
});

type ChatScreenProps = NativeStackScreenProps<RootStackParamList, 'Chat'>;

// Auto-scroll on new content only while the user is near the bottom, so
// reading history isn't interrupted by an incoming message.
const NEAR_BOTTOM_PX = 120;
// Comfortable touch targets: 44pt (iOS HIG) / 48dp (Material).
const TOUCH_TARGET = Platform.OS === 'ios' ? 44 : 48;
// The message field is taller than a button: it is the main thing here.
const INPUT_HEIGHT = 52;
// Shared, so a chat without messages doesn't hand the selector a new array on
// every store update.
const NO_MESSAGES: Message[] = [];

const keyExtractor = (item: ChatItem) => item.key;
// Date chips and bubbles are recycled separately (different layouts).
const getItemType = (item: ChatItem) => item.type;

export default function ChatScreen({ navigation, route }: ChatScreenProps) {
  const styles = useThemedStyles(createStyles);
  const { colors, isDark } = useTheme();
  const emojiTheme = useMemo(() => buildEmojiTheme(colors), [colors]);
  const chatId = route.params.chatId;
  const setCurrentChat = useChatStore(state => state.setCurrentChat);
  // Select only this chat: a message in another chat must not re-render this
  // screen.
  const chat = useChatStore(state =>
    state.chats.find(item => item.id === chatId),
  );
  const messages = useChatStore(state => state.messages[chatId] ?? NO_MESSAGES);
  const hasMoreMessages = useChatStore(
    state => state.hasMoreMessages[chatId] === true,
  );
  const loadOlderMessages = useChatStore(state => state.loadOlderMessages);
  const hiddenRead = useChatStore(state => state.hiddenRead);
  const setHiddenRead = useChatStore(state => state.setHiddenRead);
  const deleteMessage = useChatStore(state => state.deleteMessage);
  const [draft, setDraftState] = useState('');
  // The draft as of right now. `draft` is the value of the last render, so two
  // taps on Send within one frame would both read the same text and send it
  // twice; this ref is cleared synchronously by the first tap.
  const draftRef = useRef('');
  const setDraft = useCallback(
    (next: string | ((current: string) => string)) => {
      setDraftState(current => {
        const value = typeof next === 'function' ? next(current) : next;
        draftRef.current = value;
        return value;
      });
    },
    [],
  );
  // A file is being picked or sent: a second tap must not open a second picker.
  const attaching = useRef(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordMs, setRecordMs] = useState(0);
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const listRef = useRef<FlashListRef<ChatItem>>(null);
  // The glass header floats over the list; the list keeps this much room so
  // the oldest message can still scroll out from under it.
  const [headerHeight, setHeaderHeight] = useState(0);
  const nearBottom = useRef(true);
  const mounted = useRef(true);
  // A recording is starting (permission prompt): ignore further taps.
  const startingRecording = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    setCurrentChat(chatId);
    // No chat is open any more: incoming messages count as unread again.
    return () => setCurrentChat(null);
  }, [chatId, setCurrentChat]);

  // The list is inverted (offset 0 is the newest message), so it gets the rows
  // newest first and "the end" of the list is the oldest loaded message.
  const items = useMemo(() => buildChatItems(messages).reverse(), [messages]);

  const loadOlder = useCallback(() => {
    if (hasMoreMessages) {
      loadOlderMessages(chatId).catch(error => {
        console.warn(
          'Failed to load older messages:',
          error instanceof Error ? error.message : 'unknown error',
        );
      });
    }
  }, [chatId, hasMoreMessages, loadOlderMessages]);

  // Messages already here when the chat opens, and ones that have been shown
  // once, appear without animation.
  const shownIds = useRef<Set<string> | null>(null);
  if (shownIds.current === null) {
    shownIds.current = new Set(messages.map(message => message.id));
  }
  const markShown = useCallback((messageId: string) => {
    shownIds.current?.add(messageId);
  }, []);

  const scrollToEnd = useCallback(() => {
    // Inverted list: the latest message is at offset 0.
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
  }, []);

  useEffect(() => {
    let scrollTimer: ReturnType<typeof setTimeout> | undefined;
    const show = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      () => {
        setKeyboardVisible(true);
        // Keep the latest message above the keyboard.
        nearBottom.current = true;
        clearTimeout(scrollTimer);
        scrollTimer = setTimeout(scrollToEnd, 50);
      },
    );
    const hide = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide',
      () => setKeyboardVisible(false),
    );
    return () => {
      clearTimeout(scrollTimer);
      show.remove();
      hide.remove();
    };
  }, [scrollToEnd]);

  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    nearBottom.current = event.nativeEvent.contentOffset.y < NEAR_BOTTOM_PX;
  };

  const sendMessage = () => {
    const text = draftRef.current.trim();
    if (!text || !chatId) {
      return;
    }
    draftRef.current = '';
    setDraft('');
    hapticLight();
    // Your own message always scrolls into view.
    nearBottom.current = true;
    MessengerService.sendMessage(chatId, text).catch(() => {
      // Saving to SQLite failed, so nothing was shown or sent: give the text back.
      setDraft(current => current || text);
      console.warn('Failed to save message');
    });
  };

  const attach = useCallback(
    async (choice: AttachChoice) => {
      if (attaching.current) {
        return;
      }
      attaching.current = true;
      try {
        const picked = await pickMedia(choice);
        if (!picked) {
          return;
        }
        nearBottom.current = true;
        hapticLight();
        await MessengerService.sendMediaMessage(chatId, picked);
      } catch (error) {
        // Only MediaSendError text is written for the user: show nothing else.
        const message =
          error instanceof MessengerService.MediaSendError
            ? error.message
            : 'Не удалось отправить файл';
        Alert.alert('Файл не отправлен', message);
      } finally {
        attaching.current = false;
      }
    },
    [chatId],
  );

  // Stops the recording and sends it as a media message. Safe to call twice.
  const finishRecording = useCallback(async () => {
    setRecording(false);
    setRecordMs(0);
    let voice = null;
    try {
      voice = await stopRecording();
      if (!voice) {
        return;
      }
      nearBottom.current = true;
      hapticLight();
      await MessengerService.sendMediaMessage(chatId, voice);
    } catch (error) {
      Alert.alert(
        'Голосовое не отправлено',
        error instanceof MessengerService.MediaSendError
          ? error.message
          : 'Не удалось отправить голосовое сообщение',
      );
    } finally {
      // Sending made its own copy; the recording itself is not kept.
      if (voice) {
        deleteMedia(voice.uri).catch(() => {});
      }
    }
  }, [chatId]);

  const toggleRecording = useCallback(async () => {
    if (recording) {
      await finishRecording();
      return;
    }
    if (startingRecording.current) {
      return;
    }
    startingRecording.current = true;
    try {
      await stopPlayback();
      await startRecording({ onTick: setRecordMs, onLimit: finishRecording });
      if (mounted.current) {
        setRecording(true);
      }
    } catch (error) {
      if (!mounted.current) {
        // The chat was closed while the microphone was starting.
        return;
      }
      Alert.alert(
        'Запись не началась',
        error instanceof VoicePermissionError
          ? error.message
          : 'Не удалось включить микрофон',
      );
    } finally {
      startingRecording.current = false;
    }
  }, [recording, finishRecording]);

  // Leaving the chat drops a recording in progress and stops playback.
  useEffect(
    () => () => {
      cancelRecording().catch(() => {});
      stopPlayback().catch(() => {});
    },
    [],
  );

  // So does sending the app to the background: the microphone must not stay
  // open (or audio keep playing) while the user is somewhere else.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'background') {
        cancelRecording().catch(() => {});
        stopPlayback().catch(() => {});
        setRecording(false);
        setRecordMs(0);
      }
    });
    return () => subscription.remove();
  }, []);

  const insertEmoji = (emoji: EmojiType) => {
    setDraft(current => current + emoji.emoji);
  };

  const confirmDelete = useCallback(
    (messageId: string) => {
      hapticLight();
      showMessageMenu(() => {
        deleteMessage(chatId, messageId).catch(() => {
          console.warn('Failed to delete message');
        });
      });
    },
    [chatId, deleteMessage],
  );

  const peerAddress = chat?.peerAddress;
  const peerName = chat?.name ?? '?';
  const renderItem = useCallback(
    ({ item }: { item: ChatItem }) =>
      item.type === 'date' ? (
        <DateChip label={item.label} />
      ) : (
        <MessageBubble
          item={item}
          peerAddress={peerAddress}
          peerName={peerName}
          animateIn={!shownIds.current?.has(item.message.id)}
          onShown={markShown}
          onLongPress={confirmDelete}
        />
      ),
    [peerAddress, peerName, markShown, confirmDelete],
  );

  const canSend = draft.trim().length > 0;

  return (
    <SafeAreaView style={styles.container} edges={['left', 'right']}>
      <KeyboardAvoidingView
        style={styles.messages}
        // Android runs edge-to-edge (gradle.properties), so the window is not
        // resized for the keyboard there either: pad on both platforms.
        behavior="padding"
      >
        <FlashList
          ref={listRef}
          inverted
          data={items}
          keyExtractor={keyExtractor}
          getItemType={getItemType}
          renderItem={renderItem}
          // FlashList recycles bubble views and measures them itself (their
          // heights vary: markdown, images, voice).
          // Inverted: the footer sits above the oldest message, under the
          // floating header.
          ListFooterComponent={<View style={{ height: headerHeight }} />}
          contentContainerStyle={styles.list}
          style={styles.flatList}
          onScroll={onScroll}
          scrollEventThrottle={64}
          // Reaching the oldest loaded message pulls the next 50 from SQLite.
          onEndReached={loadOlder}
          onEndReachedThreshold={0.5}
          // Scrolls to the latest message when the chat opens and whenever a
          // message is added while the user is at the bottom.
          onContentSizeChange={() => {
            if (nearBottom.current) {
              scrollToEnd();
            }
          }}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          testID="message-list"
        />
        <SafeAreaView
          // The keyboard covers the home indicator: drop that inset meanwhile.
          edges={
            keyboardVisible ? ['left', 'right'] : ['bottom', 'left', 'right']
          }
          style={styles.inputRow}
        >
          <PressableScale
            style={styles.emojiButton}
            onPress={() => {
              Keyboard.dismiss();
              setEmojiOpen(true);
            }}
            accessibilityRole="button"
            accessibilityLabel="Emoji"
            testID="emoji-button"
          >
            <Text style={styles.emojiButtonText}>🙂</Text>
          </PressableScale>
          <PressableScale
            style={[styles.emojiButton, recording && styles.recordingButton]}
            onPress={toggleRecording}
            accessibilityRole="button"
            accessibilityLabel={
              recording ? 'Остановить запись и отправить' : 'Записать голосовое'
            }
            accessibilityState={{ selected: recording }}
            testID="mic-button"
          >
            <Text
              style={recording ? styles.recordingText : styles.emojiButtonText}
            >
              {recording ? `● ${formatDuration(recordMs)}` : '🎤'}
            </Text>
          </PressableScale>
          <PressableScale
            style={styles.emojiButton}
            onPress={() => showAttachMenu(attach)}
            accessibilityRole="button"
            accessibilityLabel="Прикрепить файл"
            testID="attach-button"
          >
            <Text style={styles.emojiButtonText}>📎</Text>
          </PressableScale>
          <TextInput
            style={styles.input}
            value={draft}
            onChangeText={setDraft}
            placeholder="Message"
            placeholderTextColor={colors.textSecondary}
            multiline
            accessibilityLabel="Message"
            testID="message-input"
          />
          <PressableScale
            style={[styles.sendButton, !canSend && styles.sendButtonDisabled]}
            onPress={sendMessage}
            disabled={!canSend}
            accessibilityRole="button"
            accessibilityLabel="Send message"
            testID="send-button"
          >
            <Text style={styles.sendButtonText}>Send</Text>
          </PressableScale>
        </SafeAreaView>
      </KeyboardAvoidingView>
      <SafeAreaView
        edges={['top', 'left', 'right']}
        style={styles.headerGlass}
        onLayout={event => setHeaderHeight(event.nativeEvent.layout.height)}
        testID="chat-header"
      >
        {/* Frosted glass: what scrolls under the header shows through. */}
        <BlurView
          style={StyleSheet.absoluteFill}
          blurType={isDark ? 'dark' : 'light'}
          blurAmount={20}
          reducedTransparencyFallbackColor={colors.background}
          testID="chat-header-blur"
        />
        <View style={styles.header}>
          <PressableScale
            style={styles.backButton}
            onPress={() => navigation.goBack()}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            accessibilityRole="button"
            accessibilityLabel="Back to chats"
          >
            <Text style={styles.backButtonText}>‹ Back</Text>
          </PressableScale>
          <View style={styles.headerInfo}>
            <Text style={styles.headerTitle} numberOfLines={1}>
              {chat?.name ?? 'Chat'}
            </Text>
            <Text
              style={[
                styles.peerAddress,
                !chat?.peerAddress && styles.peerAddressMissing,
              ]}
              numberOfLines={1}
              ellipsizeMode="middle"
              selectable
              testID="peer-address"
            >
              {chat?.peerAddress ?? 'No XMTP address · local only'}
            </Text>
          </View>
          <PressableScale
            style={[
              styles.headerButton,
              hiddenRead && styles.headerButtonActive,
            ]}
            onPress={() => setHiddenRead(!hiddenRead)}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            accessibilityRole="switch"
            accessibilityState={{ checked: hiddenRead }}
            accessibilityLabel="Hidden mode"
            testID="hidden-mode-button"
          >
            <EyeIcon
              color={hiddenRead ? colors.onPrimary : colors.primary}
              crossed={hiddenRead}
            />
          </PressableScale>
        </View>
      </SafeAreaView>
      <EmojiPicker
        open={emojiOpen}
        onClose={() => setEmojiOpen(false)}
        onEmojiSelected={insertEmoji}
        enableSearchBar
        theme={emojiTheme}
      />
    </SafeAreaView>
  );
}

const createStyles = (c: Palette) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: c.background,
    },
    // Floats over the top of the list; the blur and the tint sit behind
    // the header row.
    headerGlass: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      backgroundColor: c.glass,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
      overflow: 'hidden',
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 16,
      paddingTop: 12,
      paddingBottom: 8,
    },
    backButton: {
      paddingVertical: 10,
      paddingRight: 12,
    },
    backButtonText: {
      fontSize: 16,
      fontWeight: '600',
      color: c.primary,
    },
    headerInfo: {
      flex: 1,
    },
    headerTitle: {
      fontSize: 24,
      fontWeight: '700',
      color: c.text,
    },
    peerAddress: {
      fontSize: 12,
      color: c.primary,
      fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
      marginTop: 2,
    },
    peerAddressMissing: {
      color: c.textSecondary,
      fontFamily: undefined,
    },
    headerButton: {
      width: 40,
      height: 40,
      borderRadius: 20,
      marginLeft: 8,
      backgroundColor: c.primarySoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    headerButtonActive: {
      backgroundColor: c.primary,
    },
    emojiButton: {
      width: TOUCH_TARGET,
      height: TOUCH_TARGET,
      marginRight: 4,
      alignItems: 'center',
      justifyContent: 'center',
    },
    recordingButton: {
      width: 84,
      borderRadius: TOUCH_TARGET / 2,
      backgroundColor: c.errorSoft,
    },
    recordingText: {
      color: c.error,
      fontSize: 14,
      fontWeight: '700',
    },
    emojiButtonText: {
      fontSize: 26,
    },
    messages: {
      flex: 1,
    },
    flatList: {
      flex: 1,
    },
    // The list is inverted, so top and bottom padding swap places on screen.
    list: {
      paddingHorizontal: 12,
      paddingTop: 12,
      paddingBottom: 8,
    },
    inputRow: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      paddingHorizontal: 12,
      paddingTop: 10,
      paddingBottom: 10,
      backgroundColor: c.background,
    },
    // A large, rounded field that floats slightly above the composer strip.
    input: {
      flex: 1,
      minHeight: INPUT_HEIGHT,
      maxHeight: 140,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      backgroundColor: c.surface,
      borderRadius: INPUT_HEIGHT / 2,
      paddingHorizontal: 18,
      // Centers a single line in the pill; multiline grows from here.
      paddingTop: Platform.OS === 'ios' ? 15 : 12,
      paddingBottom: Platform.OS === 'ios' ? 15 : 12,
      fontSize: 17,
      color: c.text,
      shadowColor: c.shadow,
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: c.isDark ? 0.4 : 0.1,
      shadowRadius: 6,
      elevation: 3,
    },
    sendButton: {
      height: TOUCH_TARGET,
      minWidth: 72,
      marginLeft: 8,
      paddingHorizontal: 18,
      borderRadius: TOUCH_TARGET / 2,
      backgroundColor: c.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    sendButtonDisabled: {
      backgroundColor: c.primaryDisabled,
    },
    sendButtonText: {
      color: c.onPrimary,
      fontSize: 16,
      fontWeight: '600',
    },
  });
