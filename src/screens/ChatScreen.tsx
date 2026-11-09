import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ActivityIndicator,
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
import { reactToMessage } from '../MessengerReactions';
import { announceWalletKey } from '../MessengerKeyExchange';
import type { RootStackParamList } from '../navigation/types';
import MessageBubble from '../components/chat/MessageBubble';
import DateChip from '../components/chat/DateChip';
import { EyeIcon } from '../components/chat/HeaderIcons';
import {
  ATTACH_LABELS,
  ATTACH_ORDER,
  showAttachMenu,
  type AttachChoice,
} from '../components/chat/messageMenu';
import MessageActionsSheet from '../components/chat/MessageActionsSheet';
import GroupMembersSheet from '../components/chat/GroupMembersSheet';
import { groupSize, membersLabel } from '../components/chat/groupLabels';
import {
  LocationPermissionError,
  LocationUnavailableError,
  encodeLocation,
  getCurrentLocation,
} from '../services/LocationService';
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

// Цвета шторки эмодзи-пикера из палитры приложения.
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

// Автопрокрутка на новый контент только пока пользователь у самого низа,
// чтобы входящее сообщение не мешало читать историю.
const NEAR_BOTTOM_PX = 120;
// Удобные зоны нажатия: 44pt (iOS HIG) / 48dp (Material).
const TOUCH_TARGET = Platform.OS === 'ios' ? 44 : 48;
const INPUT_ICON_WIDTH = 38;
// Поле ввода выше кнопки: это главное на экране.
const INPUT_HEIGHT = 52;
// Общий пустой массив, чтобы чат без сообщений не отдавал селектору новый
// массив при каждом обновлении стора.
const NO_MESSAGES: Message[] = [];

const keyExtractor = (item: ChatItem) => item.key;
// Чипы дат и пузыри переиспользуются раздельно (разная разметка).
const getItemType = (item: ChatItem) => item.type;

export default function ChatScreen({ navigation, route }: ChatScreenProps) {
  const styles = useThemedStyles(createStyles);
  const { colors, isDark } = useTheme();
  const emojiTheme = useMemo(() => buildEmojiTheme(colors), [colors]);
  const chatId = route.params.chatId;
  const setCurrentChat = useChatStore(state => state.setCurrentChat);
  // Выбираем только этот чат: сообщение в другом чате не должно перерисовывать
  // этот экран.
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
  // Черновик на текущий момент. `draft` — значение из последнего рендера, так что
  // два тапа по «Отправить» в одном кадре прочитали бы один и тот же текст и
  // отправили бы его дважды; этот ref первый тап очищает синхронно.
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
  // Файл выбирается или отправляется: второй тап не должен открыть второй пикер.
  const attaching = useRef(false);
  // Сжатие и отправка файла занимают секунды: скрепка показывает, что идёт работа.
  const [attachBusy, setAttachBusy] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  // Android: варианты вложения во внутренней шторке (см. showAttachMenu).
  const [attachSheetOpen, setAttachSheetOpen] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordMs, setRecordMs] = useState(0);
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const listRef = useRef<FlashListRef<ChatItem>>(null);
  // Стеклянная шапка плавает над списком; список держит под неё столько места,
  // чтобы самое старое сообщение всё равно можно было вывести из-под неё.
  const [headerHeight, setHeaderHeight] = useState(0);
  const nearBottom = useRef(true);
  const mounted = useRef(true);
  // Запись стартует (запрос разрешения): остальные тапы игнорируем.
  const startingRecording = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    setCurrentChat(chatId);
    // Открытого чата больше нет: входящие снова считаются непрочитанными.
    return () => setCurrentChat(null);
  }, [chatId, setCurrentChat]);

  // Ключ кошелька заранее, пока есть интернет: пригодится «Вышке». В скрытом
  // режиме не отправляем: собеседник понял бы, что чат открыли.
  const directPeerAddress = chat?.peerAddress;
  useEffect(() => {
    if (directPeerAddress && !useChatStore.getState().hiddenRead) {
      announceWalletKey(directPeerAddress);
    }
  }, [directPeerAddress]);

  // Список перевёрнут (offset 0 — самое новое сообщение), поэтому строки идут от
  // новых к старым, а «конец» списка — самое старое загруженное сообщение.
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

  // Сообщения, которые уже были при открытии чата, и уже показанные один раз
  // появляются без анимации.
  const shownIds = useRef<Set<string> | null>(null);
  if (shownIds.current === null) {
    shownIds.current = new Set(messages.map(message => message.id));
  }
  const markShown = useCallback((messageId: string) => {
    shownIds.current?.add(messageId);
  }, []);

  const scrollToEnd = useCallback(() => {
    // Список перевёрнут: последнее сообщение на offset 0.
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
  }, []);

  useEffect(() => {
    let scrollTimer: ReturnType<typeof setTimeout> | undefined;
    const show = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      () => {
        setKeyboardVisible(true);
        // Держим последнее сообщение над клавиатурой.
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
    // Своё сообщение всегда прокручивается в зону видимости.
    nearBottom.current = true;
    MessengerService.sendMessage(chatId, text).catch(() => {
      // Запись в SQLite не удалась, значит ничего не показано и не отправлено: возвращаем текст.
      setDraft(current => current || text);
      console.warn('Failed to save message');
    });
  };

  // Отправляет текущую позицию сообщением с геопозицией (`[LOCATION:lat:lon]`).
  const shareLocation = useCallback(async () => {
    try {
      const coords = await getCurrentLocation();
      nearBottom.current = true;
      hapticLight();
      await MessengerService.sendMessage(chatId, encodeLocation(coords));
    } catch (error) {
      // Пользователю показываем только наши собственные тексты ошибок.
      Alert.alert(
        'Геолокация не отправлена',
        error instanceof LocationPermissionError ||
          error instanceof LocationUnavailableError
          ? error.message
          : 'Не удалось отправить геолокацию',
      );
    }
  }, [chatId]);

  const attach = useCallback(
    async (choice: AttachChoice) => {
      if (attaching.current) {
        return;
      }
      attaching.current = true;
      if (choice === 'location') {
        try {
          await shareLocation();
        } finally {
          attaching.current = false;
        }
        return;
      }
      try {
        const picked = await pickMedia(choice);
        if (!picked) {
          return;
        }
        nearBottom.current = true;
        hapticLight();
        setAttachBusy(true);
        await MessengerService.sendMediaMessage(chatId, picked);
      } catch (error) {
        // Пользователю показываем только текст MediaSendError, больше ничего.
        const message =
          error instanceof MessengerService.MediaSendError
            ? error.message
            : 'Не удалось отправить файл';
        Alert.alert('Файл не отправлен', message);
      } finally {
        attaching.current = false;
        setAttachBusy(false);
      }
    },
    [chatId, shareLocation],
  );

  const openAttachMenu = useCallback(() => {
    if (Platform.OS === 'ios') {
      showAttachMenu(attach);
    } else {
      setAttachSheetOpen(true);
    }
  }, [attach]);

  const attachActions = useMemo(
    () =>
      ATTACH_ORDER.map(choice => ({
        key: choice,
        label: ATTACH_LABELS[choice],
        onPress: () => {
          attach(choice);
        },
      })),
    [attach],
  );

  // Останавливает запись и отправляет её как медиасообщение. Повторный вызов безопасен.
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
      // При отправке сделана своя копия; саму запись не храним.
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
        // Чат закрыли, пока микрофон запускался.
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

  // Уход из чата сбрасывает идущую запись и останавливает воспроизведение.
  useEffect(
    () => () => {
      cancelRecording().catch(() => {});
      stopPlayback().catch(() => {});
    },
    [],
  );

  // То же при уходе приложения в фон: микрофон не должен оставаться открытым
  // (а звук — играть), пока пользователь занят другим.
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

  const openMessageMenu = useCallback((messageId: string) => {
    hapticLight();
    setMenuFor(messageId);
  }, []);

  const react = useCallback(
    (messageId: string, emoji: string) => {
      reactToMessage(chatId, messageId, emoji).catch(() => {
        console.warn('Failed to save a reaction');
      });
    },
    [chatId],
  );

  const menuMessage = menuFor
    ? messages.find(message => message.id === menuFor)
    : undefined;
  const messageActions = useMemo(
    () =>
      menuFor
        ? [
            {
              key: 'delete',
              label: 'Удалить',
              destructive: true,
              onPress: () => {
                deleteMessage(chatId, menuFor).catch(() => {
                  console.warn('Failed to delete message');
                });
              },
            },
          ]
        : [],
    [chatId, deleteMessage, menuFor],
  );

  const isGroup = Boolean(chat?.groupId);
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
          onLongPress={openMessageMenu}
          onReact={react}
          isGroup={isGroup}
        />
      ),
    [peerAddress, peerName, markShown, openMessageMenu, react, isGroup],
  );

  const canSend = draft.trim().length > 0;
  // Внутри заголовка, в начале строки: длинное имя обрежется, а булавка останется.
  const pinMark = chat?.isPinned ? (
    <Text
      style={styles.pinIcon}
      accessibilityLabel="Закреплён"
      testID="chat-pin-icon"
    >
      📌{' '}
    </Text>
  ) : null;

  return (
    <SafeAreaView style={styles.container} edges={['left', 'right']}>
      <KeyboardAvoidingView
        style={styles.messages}
        // Android работает edge-to-edge (gradle.properties), поэтому окно там тоже не
        // ужимается под клавиатуру: отступ делаем на обеих платформах.
        behavior="padding"
      >
        <FlashList
          ref={listRef}
          inverted
          data={items}
          keyExtractor={keyExtractor}
          getItemType={getItemType}
          renderItem={renderItem}
          // FlashList переиспользует пузыри и сам их измеряет (высота разная: markdown,
          // картинки, голосовые).
          // Список перевёрнут: футер оказывается над самым старым сообщением, под
          // плавающей шапкой.
          ListFooterComponent={<View style={{ height: headerHeight }} />}
          contentContainerStyle={styles.list}
          style={styles.flatList}
          onScroll={onScroll}
          scrollEventThrottle={64}
          // Дойдя до самого старого загруженного сообщения, подгружаем следующие 50 из SQLite.
          onEndReached={loadOlder}
          onEndReachedThreshold={0.5}
          // Прокручивает к последнему сообщению при открытии чата и когда добавилось
          // сообщение, пока пользователь внизу.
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
          // Клавиатура закрывает home indicator: на это время убираем отступ под него.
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
            onPress={openAttachMenu}
            accessibilityRole="button"
            accessibilityLabel="Прикрепить файл"
            testID="attach-button"
          >
            {attachBusy ? (
              <ActivityIndicator color={colors.primary} testID="attach-busy" />
            ) : (
              <Text style={styles.emojiButtonText}>📎</Text>
            )}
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
        {/* Матовое стекло: то, что прокручивается под шапкой, просвечивает. */}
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
          {isGroup ? (
            // Группа: название и число участников; по тапу — список участников.
            <PressableScale
              style={styles.headerInfo}
              pressedScale={0.98}
              onPress={() => setMembersOpen(true)}
              accessibilityRole="button"
              accessibilityLabel="Участники группы"
              testID="group-header"
            >
              <Text style={styles.headerTitle} numberOfLines={1}>
                {pinMark}
                {chat?.name ?? 'Группа'}
              </Text>
              <Text style={styles.groupMembers} testID="group-members-count">
                {membersLabel(groupSize(chat?.participants))}
              </Text>
            </PressableScale>
          ) : (
            <View style={styles.headerInfo}>
              <Text style={styles.headerTitle} numberOfLines={1}>
                {pinMark}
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
          )}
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
      <MessageActionsSheet
        visible={menuFor !== null}
        myReaction={menuMessage?.reactions?.me}
        onReact={emoji => {
          if (menuFor) {
            react(menuFor, emoji);
          }
        }}
        actions={messageActions}
        onClose={() => setMenuFor(null)}
      />
      <MessageActionsSheet
        visible={attachSheetOpen}
        actions={attachActions}
        onClose={() => setAttachSheetOpen(false)}
      />
      {isGroup ? (
        <GroupMembersSheet
          visible={membersOpen}
          participants={chat?.participants ?? []}
          onClose={() => setMembersOpen(false)}
        />
      ) : null}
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
    // Плавает над верхом списка; размытие и подложка лежат под строкой
    // шапки.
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
    pinIcon: {
      fontSize: 15,
    },
    peerAddress: {
      fontSize: 12,
      color: c.primary,
      fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
      marginTop: 2,
    },
    groupMembers: {
      fontSize: 13,
      color: c.textSecondary,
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
    // Кнопки уже высоты касания: на экране 360 dp три кнопки по 48 и «Send»
    // оставляли полю меньше 70 dp, и «Message» переносился на две строки.
    emojiButton: {
      width: INPUT_ICON_WIDTH,
      height: TOUCH_TARGET,
      flexShrink: 0,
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
    // Список перевёрнут, поэтому верхний и нижний отступы на экране меняются местами.
    list: {
      paddingHorizontal: 12,
      paddingTop: 12,
      paddingBottom: 8,
    },
    inputRow: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      paddingHorizontal: 8,
      paddingTop: 10,
      paddingBottom: 10,
      backgroundColor: c.background,
    },
    // Крупное скруглённое поле, чуть приподнятое над полосой ввода.
    input: {
      flex: 1,
      minWidth: 0,
      minHeight: INPUT_HEIGHT,
      maxHeight: 140,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      backgroundColor: c.surface,
      borderRadius: INPUT_HEIGHT / 2,
      marginLeft: 4,
      paddingHorizontal: 14,
      // Центрирует одну строку в «таблетке»; многострочный текст растёт отсюда.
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
      flexShrink: 0,
      minWidth: 60,
      marginLeft: 6,
      paddingHorizontal: 12,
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
