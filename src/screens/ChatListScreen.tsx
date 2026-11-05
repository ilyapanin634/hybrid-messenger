import React, { useCallback, useMemo, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Chat, useChatStore } from '../store/useChatStore';
import type { RootStackParamList } from '../navigation/types';
import { SAVED_CHAT_ID } from '../store/savedMessages';
import {
  BookmarkIcon,
  GroupIcon,
  ProfileIcon,
  SearchIcon,
} from '../components/chat/HeaderIcons';
import { filterChats } from '../components/chat/chatSearch';
import { groupSize, membersLabel } from '../components/chat/groupLabels';
import { showChatMenu } from '../components/chat/messageMenu';
import SwipeableRow from '../components/chat/SwipeableRow';
import { useTheme, useThemedStyles } from '../theme/useTheme';
import type { Palette } from '../theme/colors';
import PressableScale from '../components/PressableScale';

type ChatListNavigationProp = NativeStackNavigationProp<
  RootStackParamList,
  'ChatList'
>;

const keyExtractor = (item: Chat) => item.id;

type ChatRowProps = {
  item: Chat;
  onOpen: (chatId: string) => void;
  onToggleArchive: (chat: Chat) => void;
  onTogglePin: (chat: Chat) => void;
};

// Мемоизирован: новое сообщение в одном чате перерисовывает только его строку.
const ChatRow = React.memo(function ChatRowView({
  item,
  onOpen,
  onToggleArchive,
  onTogglePin,
}: ChatRowProps) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const isSaved = item.id === SAVED_CHAT_ID;
  const isGroup = Boolean(item.groupId);
  const row = (
    <PressableScale
      style={styles.chatRow}
      // Строка целиком: нажатие мягче, чем у кнопки.
      pressedScale={0.98}
      pressedOpacity={0.85}
      onPress={() => onOpen(item.id)}
      onLongPress={
        isSaved
          ? undefined
          : () =>
              showChatMenu({
                archived: !!item.isArchived,
                pinned: !!item.isPinned,
                onToggleArchive: () => onToggleArchive(item),
                onTogglePin: () => onTogglePin(item),
              })
      }
      testID={`chat-row-${item.id}`}
    >
      <View style={styles.avatar}>
        {isSaved ? (
          <BookmarkIcon color={colors.onPrimary} notchColor={colors.primary} />
        ) : isGroup ? (
          <GroupIcon color={colors.onPrimary} size={30} />
        ) : (
          <Text style={styles.avatarText}>
            {item.name.charAt(0).toUpperCase()}
          </Text>
        )}
      </View>
      <View style={styles.chatContent}>
        <View style={styles.nameRow}>
          <Text style={styles.chatName} numberOfLines={1}>
            {item.name}
          </Text>
          {item.isPinned ? (
            <Text style={styles.pinIcon} testID={`pin-icon-${item.id}`}>
              📌
            </Text>
          ) : null}
          {isGroup ? (
            <Text style={styles.groupTag} testID={`group-size-${item.id}`}>
              {membersLabel(groupSize(item.participants))}
            </Text>
          ) : null}
        </View>
        <Text style={styles.lastMessage} numberOfLines={1}>
          {item.lastMessage || 'No messages yet'}
        </Text>
      </View>
      {item.unreadCount > 0 ? (
        <View style={styles.badge}>
          <Text style={styles.badgeText}>{item.unreadCount}</Text>
        </View>
      ) : null}
    </PressableScale>
  );
  if (isSaved) {
    return row;
  }
  return (
    <SwipeableRow
      // FlashList переиспользует строки: строка, сдвинутая свайпом для одного чата,
      // не должна остаться открытой, когда её отдадут другому, поэтому перемонтируем по чату.
      key={item.id}
      actionLabel={item.isArchived ? 'Вернуть' : 'Архив'}
      onAction={() => onToggleArchive(item)}
      actionTestID={`archive-action-${item.id}`}
    >
      {row}
    </SwipeableRow>
  );
});

export default function ChatListScreen() {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  const navigation = useNavigation<ChatListNavigationProp>();
  const allChats = useChatStore(state => state.chats);
  const setChatArchived = useChatStore(state => state.setChatArchived);
  const setChatPinned = useChatStore(state => state.setChatPinned);
  const [showArchive, setShowArchive] = useState(false);
  const archivedCount = useMemo(
    () => allChats.filter(chat => chat.isArchived).length,
    [allChats],
  );
  const [query, setQuery] = useState('');
  // Saved Messages всегда закреплено сверху и никогда не архивируется.
  const tabChats = useMemo(
    () =>
      showArchive
        ? allChats.filter(chat => chat.isArchived)
        : [
            ...allChats.filter(chat => chat.id === SAVED_CHAT_ID),
            ...allChats.filter(
              chat => chat.id !== SAVED_CHAT_ID && !chat.isArchived,
            ),
          ],
    [allChats, showArchive],
  );
  // Поиск фильтрует открытую вкладку и не меняет порядок, так что найденное
  // Saved Messages остаётся сверху.
  const chats = useMemo(() => filterChats(tabChats, query), [tabChats, query]);

  const toggleArchive = useCallback(
    (chat: Chat) => {
      setChatArchived(chat.id, !chat.isArchived).catch(() => {
        console.warn('Failed to change the archive state of a chat');
      });
    },
    [setChatArchived],
  );

  const togglePin = useCallback(
    (chat: Chat) => {
      setChatPinned(chat.id, !chat.isPinned).catch(() => {
        console.warn('Failed to change the pinned state of a chat');
      });
    },
    [setChatPinned],
  );

  const openChat = useCallback(
    (chatId: string) => navigation.navigate('Chat', { chatId }),
    [navigation],
  );

  const renderChat = useCallback(
    ({ item }: { item: Chat }) => (
      <ChatRow
        item={item}
        onOpen={openChat}
        onToggleArchive={toggleArchive}
        onTogglePin={togglePin}
      />
    ),
    [openChat, toggleArchive, togglePin],
  );

  return (
    <SafeAreaView style={styles.container} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Chats</Text>
        <View style={styles.headerButtons}>
          <PressableScale
            style={[styles.addButton, styles.profileButton]}
            onPress={() => navigation.navigate('Profile')}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            accessibilityRole="button"
            accessibilityLabel="Профиль"
            testID="profile-button"
          >
            <ProfileIcon color={colors.primary} />
          </PressableScale>
          <PressableScale
            style={[styles.addButton, styles.profileButton]}
            onPress={() => navigation.navigate('CreateGroup')}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            accessibilityRole="button"
            accessibilityLabel="Новая группа"
            testID="create-group-button"
          >
            <GroupIcon color={colors.primary} size={22} />
          </PressableScale>
          <PressableScale
            style={styles.addButton}
            onPress={() => navigation.navigate('AddContact')}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            accessibilityRole="button"
            accessibilityLabel="Add contact"
            testID="add-contact-button"
          >
            <Text style={styles.addButtonText}>+</Text>
          </PressableScale>
        </View>
      </View>
      <View style={styles.searchBar} testID="chat-search">
        <SearchIcon color={colors.textSecondary} />
        <TextInput
          style={styles.searchInput}
          value={query}
          onChangeText={setQuery}
          placeholder="Поиск"
          placeholderTextColor={colors.textSecondary}
          autoCorrect={false}
          autoCapitalize="none"
          clearButtonMode="while-editing"
          returnKeyType="search"
          accessibilityLabel="Поиск по чатам"
          testID="chat-search-input"
        />
        {query ? (
          // На Android нет встроенного «крестика» в поле, поэтому свой.
          <PressableScale
            style={styles.searchClear}
            onPress={() => setQuery('')}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            accessibilityRole="button"
            accessibilityLabel="Очистить поиск"
            testID="chat-search-clear"
          >
            <Text style={styles.searchClearText}>✕</Text>
          </PressableScale>
        ) : null}
      </View>
      <View style={styles.tabs}>
        <PressableScale
          style={[styles.tab, !showArchive && styles.tabActive]}
          onPress={() => setShowArchive(false)}
          accessibilityRole="tab"
          accessibilityState={{ selected: !showArchive }}
          testID="tab-chats"
        >
          <Text style={[styles.tabText, !showArchive && styles.tabTextActive]}>
            Чаты
          </Text>
        </PressableScale>
        <PressableScale
          style={[styles.tab, showArchive && styles.tabActive]}
          onPress={() => setShowArchive(true)}
          accessibilityRole="tab"
          accessibilityState={{ selected: showArchive }}
          testID="tab-archive"
        >
          <Text style={[styles.tabText, showArchive && styles.tabTextActive]}>
            {archivedCount > 0 ? `Архив (${archivedCount})` : 'Архив'}
          </Text>
        </PressableScale>
      </View>
      <FlashList
        data={chats}
        ListEmptyComponent={
          query.trim() ? (
            <Text style={styles.empty} testID="search-empty">
              Ничего не найдено
            </Text>
          ) : showArchive ? (
            <Text style={styles.empty} testID="archive-empty">
              В архиве пусто
            </Text>
          ) : undefined
        }
        keyExtractor={keyExtractor}
        renderItem={renderChat}
        // FlashList переиспользует строки вместо монтирования новых и сам их измеряет
        // (высота растёт вместе с системным размером шрифта).
        contentContainerStyle={styles.list}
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
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 16,
      paddingTop: 16,
      paddingBottom: 8,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
    },
    headerTitle: {
      fontSize: 24,
      fontWeight: '700',
      color: c.text,
    },
    headerButtons: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    profileButton: {
      marginRight: 10,
    },
    addButton: {
      width: 36,
      height: 36,
      borderRadius: 18,
      backgroundColor: c.primarySoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    addButtonText: {
      color: c.primary,
      fontSize: 24,
      fontWeight: '600',
      lineHeight: 26,
    },
    searchBar: {
      flexDirection: 'row',
      alignItems: 'center',
      marginHorizontal: 16,
      marginTop: 10,
      paddingHorizontal: 12,
      height: 40,
      borderRadius: 12,
      backgroundColor: c.surfaceMuted,
    },
    searchInput: {
      flex: 1,
      marginLeft: 8,
      paddingVertical: 0,
      fontSize: 16,
      color: c.text,
    },
    searchClear: {
      width: 24,
      height: 24,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
    },
    searchClearText: {
      fontSize: 14,
      color: c.textSecondary,
    },
    tabs: {
      flexDirection: 'row',
      paddingHorizontal: 16,
      paddingVertical: 8,
    },
    tab: {
      paddingHorizontal: 14,
      paddingVertical: 6,
      borderRadius: 16,
      marginRight: 8,
    },
    tabActive: {
      backgroundColor: c.primarySoft,
    },
    tabText: {
      fontSize: 14,
      fontWeight: '600',
      color: c.textSecondary,
    },
    tabTextActive: {
      color: c.primary,
    },
    empty: {
      textAlign: 'center',
      color: c.textSecondary,
      marginTop: 32,
    },
    list: {
      paddingHorizontal: 16,
      paddingBottom: 16,
    },
    chatRow: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 12,
    },
    avatar: {
      width: 52,
      height: 52,
      borderRadius: 26,
      backgroundColor: c.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    avatarText: {
      color: c.onPrimary,
      fontSize: 20,
      fontWeight: '600',
    },
    chatContent: {
      flex: 1,
      marginLeft: 12,
    },
    nameRow: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    chatName: {
      flexShrink: 1,
      fontSize: 16,
      fontWeight: '600',
      color: c.text,
    },
    pinIcon: {
      marginLeft: 6,
      fontSize: 12,
    },
    groupTag: {
      marginLeft: 6,
      fontSize: 12,
      color: c.textSecondary,
    },
    lastMessage: {
      fontSize: 14,
      color: c.textSecondary,
      marginTop: 2,
    },
    badge: {
      backgroundColor: c.primary,
      borderRadius: 12,
      minWidth: 20,
      height: 20,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 6,
    },
    badgeText: {
      color: c.onPrimary,
      fontSize: 12,
      fontWeight: '700',
    },
  });
