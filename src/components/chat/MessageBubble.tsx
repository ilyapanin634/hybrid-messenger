import React, { useLayoutEffect, useRef } from 'react';
import {
  Animated,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Avatar from './Avatar';
import MessageStatusIcon from './MessageStatusIcon';
import MediaContent from './MediaContent';
import MessageText from './MessageText';
import LocationCard from './LocationCard';
import ReactionPills from './ReactionPills';
import { avatarColor, formatTime, type MessageItem } from './chatItems';
import { parseLocation } from '../../services/LocationService';
import { shortAddress } from '../../store/shortAddress';
import { useChatStore } from '../../store/useChatStore';
import { useThemedStyles } from '../../theme/useTheme';
import type { Palette } from '../../theme/colors';

type MessageBubbleProps = {
  item: MessageItem;
  peerAddress?: string;
  peerName: string;
  // Пружинкой появляются только сообщения, пришедшие при открытом чате;
  // история показывается сразу, чтобы открытие чата не анимировало все пузыри.
  animateIn: boolean;
  // Вызывается, когда сообщение показано, чтобы оно не анимировалось снова,
  // если список перемонтирует его после прокрутки.
  onShown?: (messageId: string) => void;
  onLongPress?: (messageId: string) => void;
  // Тап по чипу реакции под пузырём (переключает вашу реакцию).
  onReact?: (messageId: string, emoji: string) => void;
  // В группе пузыри собеседников показывают автора (имя и его аватар).
  isGroup?: boolean;
};

export const AVATAR_SIZE = 28;
const RADIUS = 20;
// Углы со стороны отправителя острее: нижний — это «хвостик», а верхний тоже,
// если пузырь продолжает серию, как в нативных мессенджерах.
const TAIL_RADIUS = 6;

function MessageBubble({
  item,
  peerAddress,
  peerName,
  animateIn,
  onShown,
  onLongPress,
  onReact,
  isGroup = false,
}: MessageBubbleProps) {
  const { message, isMine, isFirstInGroup, isLastInGroup } = item;
  const styles = useThemedStyles(createStyles);
  const progress = useRef(new Animated.Value(animateIn ? 0 : 1)).current;

  // Срабатывает на каждое СООБЩЕНИЕ, а не на каждый смонтированный компонент:
  // FlashList переиспользует пузырь под другое сообщение, меняя ему пропсы, и
  // «один раз при монтировании» пропустил бы новое сообщение (без onShown и с
  // недоигранной анимацией от прошлого). Layout-эффект — чтобы переиспользованный
  // пузырь ни разу не отрисовался со старой прозрачностью.
  useLayoutEffect(() => {
    onShown?.(message.id);
    if (!animateIn) {
      progress.setValue(1);
      return;
    }
    progress.setValue(0);
    const spring = Animated.spring(progress, {
      toValue: 1,
      friction: 7,
      tension: 90,
      useNativeDriver: true,
    });
    spring.start();
    return () => spring.stop();
    // Перезапускает это только другое сообщение; animateIn становится false сразу
    // после onShown и не должен обрывать анимацию.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [message.id]);

  const animatedStyle = {
    opacity: progress.interpolate({
      inputRange: [0, 0.6, 1],
      outputRange: [0, 1, 1],
    }),
    transform: [
      {
        translateY: progress.interpolate({
          inputRange: [0, 1],
          outputRange: [24, 0],
        }),
      },
      {
        scale: progress.interpolate({
          inputRange: [0, 1],
          outputRange: [0.92, 1],
        }),
      },
    ],
  };

  // Сообщение с геопозицией — это просто текст-маркер; рисуем вместо него карточку.
  // mediaKind, а не mediaUrl: у удалённого файла ссылки нет, но вложение было.
  const hasMedia = Boolean(message.mediaUrl || message.mediaKind);
  const location = hasMedia ? null : parseLocation(message.text);
  // В группе у каждого пузыря собеседника свой автор.
  const authorAddress = isGroup ? message.senderId : peerAddress;
  // Селектор отдаёт строку: новый контакт перерисует только пузыри этого автора.
  const authorNickname = useChatStore(state =>
    isGroup ? state.contacts[message.senderId.toLowerCase()] : undefined,
  );
  const authorName = isGroup
    ? authorNickname ?? shortAddress(message.senderId)
    : peerName;

  const corners = isMine
    ? {
        borderTopRightRadius: isFirstInGroup ? RADIUS : TAIL_RADIUS,
        borderBottomRightRadius: TAIL_RADIUS,
      }
    : {
        borderTopLeftRadius: isFirstInGroup ? RADIUS : TAIL_RADIUS,
        borderBottomLeftRadius: TAIL_RADIUS,
      };

  return (
    <Animated.View
      style={[
        styles.row,
        isMine ? styles.rowMine : styles.rowTheirs,
        isLastInGroup ? styles.groupEnd : null,
        animatedStyle,
      ]}
      testID={`message-${message.id}`}
    >
      {!isMine ? (
        <View style={styles.avatarSlot}>
          {isLastInGroup ? (
            <Avatar
              address={authorAddress}
              name={authorName}
              size={AVATAR_SIZE}
            />
          ) : null}
        </View>
      ) : null}
      <View style={[styles.column, isMine ? styles.columnMine : null]}>
        {isGroup && !isMine && isFirstInGroup ? (
          <Text
            style={[styles.author, { color: avatarColor(message.senderId) }]}
            numberOfLines={1}
            testID={`author-${message.id}`}
          >
            {authorName}
          </Text>
        ) : null}
        <Pressable
          onLongPress={() => onLongPress?.(message.id)}
          delayLongPress={350}
          accessibilityHint="Long press for message options"
          testID={`bubble-${message.id}`}
          style={[
            styles.bubble,
            isMine ? styles.bubbleMine : styles.bubbleTheirs,
            corners,
            message.status === 'failed' ? styles.bubbleFailed : null,
          ]}
        >
          {hasMedia ? (
            <MediaContent
              // Его собственное состояние (открытый просмотр картинки) относится к одному
              // сообщению; переиспользованный пузырь должен начинать с чистого листа.
              key={`media-${message.id}`}
              message={message}
              isMine={isMine}
              onLongPress={() => onLongPress?.(message.id)}
            />
          ) : null}
          {location ? (
            <LocationCard
              key={`location-${message.id}`}
              coords={location}
              isMine={isMine}
            />
          ) : message.text ? (
            <MessageText
              // Раскрытые спойлеры относятся к одному сообщению: переиспользованный пузырь
              // не должен показывать открытым спойлер чужого сообщения.
              key={`text-${message.id}`}
              text={message.text}
              isMine={isMine}
            />
          ) : null}
        </Pressable>
        <ReactionPills
          reactions={message.reactions}
          isMine={isMine}
          onToggle={emoji => onReact?.(message.id, emoji)}
        />
        <View style={[styles.meta, isMine ? styles.metaMine : null]}>
          <Text style={styles.time}>{formatTime(message.timestamp)}</Text>
          {isMine && message.status ? (
            <MessageStatusIcon status={message.status} />
          ) : null}
        </View>
      </View>
    </Animated.View>
  );
}

// buildChatItems на каждое изменение создаёт новые объекты, поэтому сравниваем
// то, что пузырь реально рисует: смена статуса перерисует один пузырь, а не список.
const sameBubble = (prev: MessageBubbleProps, next: MessageBubbleProps) =>
  prev.item.message === next.item.message &&
  prev.item.isMine === next.item.isMine &&
  prev.item.isFirstInGroup === next.item.isFirstInGroup &&
  prev.item.isLastInGroup === next.item.isLastInGroup &&
  prev.peerAddress === next.peerAddress &&
  prev.peerName === next.peerName &&
  prev.animateIn === next.animateIn &&
  prev.onShown === next.onShown &&
  prev.onLongPress === next.onLongPress &&
  prev.onReact === next.onReact &&
  prev.isGroup === next.isGroup;

export default React.memo(MessageBubble, sameBubble);

const createStyles = (c: Palette) =>
  StyleSheet.create({
    row: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      marginTop: 2,
    },
    rowMine: {
      justifyContent: 'flex-end',
    },
    rowTheirs: {
      justifyContent: 'flex-start',
    },
    groupEnd: {
      marginBottom: 8,
    },
    avatarSlot: {
      width: AVATAR_SIZE,
      marginRight: 8,
      // Выравнивает аватар по пузырю, над строкой времени.
      marginBottom: 18,
    },
    author: {
      fontSize: 12,
      fontWeight: '600',
      marginLeft: 6,
      marginBottom: 2,
    },
    column: {
      maxWidth: '78%',
      alignItems: 'flex-start',
    },
    columnMine: {
      alignItems: 'flex-end',
    },
    bubble: {
      borderRadius: RADIUS,
      paddingHorizontal: 14,
      paddingVertical: 9,
      ...Platform.select({
        ios: {
          shadowColor: c.shadow,
          shadowOpacity: 0.1,
          shadowRadius: 3,
          shadowOffset: { width: 0, height: 1 },
        },
        default: { elevation: 1 },
      }),
    },
    bubbleMine: {
      backgroundColor: c.bubbleMine,
    },
    bubbleTheirs: {
      backgroundColor: c.bubbleTheirs,
    },
    bubbleFailed: {
      opacity: 0.75,
      borderWidth: 1,
      borderColor: c.error,
    },
    meta: {
      flexDirection: 'row',
      alignItems: 'center',
      marginTop: 3,
      marginHorizontal: 6,
      minHeight: 15,
    },
    metaMine: {
      justifyContent: 'flex-end',
    },
    time: {
      fontSize: 11,
      color: c.textSecondary,
    },
  });
