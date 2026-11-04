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
import { formatTime, type MessageItem } from './chatItems';
import { useThemedStyles } from '../../theme/useTheme';
import type { Palette } from '../../theme/colors';

type MessageBubbleProps = {
  item: MessageItem;
  peerAddress?: string;
  peerName: string;
  // Only messages that arrive while the chat is open spring in; history
  // appears at rest so opening a chat doesn't animate every bubble.
  animateIn: boolean;
  // Called once the message has been shown, so it doesn't animate again if
  // the list remounts it after scrolling.
  onShown?: (messageId: string) => void;
  // Long press on the bubble (opens the message menu).
  onLongPress?: (messageId: string) => void;
};

export const AVATAR_SIZE = 28;
const RADIUS = 20;
// Corners on the sender's side are tighter: the bottom one is the "tail", and
// the top one too where the bubble continues a run, like native messengers.
const TAIL_RADIUS = 6;

function MessageBubble({
  item,
  peerAddress,
  peerName,
  animateIn,
  onShown,
  onLongPress,
}: MessageBubbleProps) {
  const { message, isMine, isFirstInGroup, isLastInGroup } = item;
  const styles = useThemedStyles(createStyles);
  const progress = useRef(new Animated.Value(animateIn ? 0 : 1)).current;

  // Runs per MESSAGE, not per mounted component: FlashList recycles a bubble
  // for another message by changing its props, so "once on mount" would skip
  // the new message (no onShown, and a half-finished animation carried over).
  // A layout effect, so a recycled bubble never paints with the old opacity.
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
    // Only a different message restarts this; animateIn turns false right
    // after onShown and must not cut the animation short.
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
            <Avatar address={peerAddress} name={peerName} size={AVATAR_SIZE} />
          ) : null}
        </View>
      ) : null}
      <View style={[styles.column, isMine ? styles.columnMine : null]}>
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
          {message.mediaUrl ? (
            <MediaContent
              // Its own state (an open image viewer) belongs to one message;
              // a recycled bubble must start fresh.
              key={`media-${message.id}`}
              message={message}
              isMine={isMine}
              onLongPress={() => onLongPress?.(message.id)}
            />
          ) : null}
          {message.text ? (
            <MessageText
              // Revealed spoilers belong to one message: a recycled bubble
              // must not show another message's spoiler uncovered.
              key={`text-${message.id}`}
              text={message.text}
              isMine={isMine}
            />
          ) : null}
        </Pressable>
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

// buildChatItems makes new item objects on every change, so compare what the
// bubble actually draws: a status update re-renders one bubble, not the list.
const sameBubble = (prev: MessageBubbleProps, next: MessageBubbleProps) =>
  prev.item.message === next.item.message &&
  prev.item.isMine === next.item.isMine &&
  prev.item.isFirstInGroup === next.item.isFirstInGroup &&
  prev.item.isLastInGroup === next.item.isLastInGroup &&
  prev.peerAddress === next.peerAddress &&
  prev.peerName === next.peerName &&
  prev.animateIn === next.animateIn &&
  prev.onShown === next.onShown &&
  prev.onLongPress === next.onLongPress;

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
      // Lines the avatar up with the bubble, above the time row.
      marginBottom: 18,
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
      // A barely visible lift.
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
