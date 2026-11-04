import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import PressableScale from '../PressableScale';
import { PinIcon } from './HeaderIcons';
import {
  formatCoordinates,
  openInMaps,
  type Coordinates,
} from '../../services/LocationService';
import { useTheme, useThemedStyles } from '../../theme/useTheme';
import type { Palette } from '../../theme/colors';

type LocationCardProps = {
  coords: Coordinates;
  isMine: boolean;
};

/**
 * Отправленная геопозиция: метка, координаты и кнопка, открывающая их в
 * картах телефона. Только из View: картинка карты означала бы запрос к
 * тайловому серверу при каждом показе сообщения (см. LocationService).
 */
export default function LocationCard({ coords, isMine }: LocationCardProps) {
  const styles = useThemedStyles(createStyles);
  const { colors } = useTheme();
  return (
    <View style={styles.card} testID="location-card">
      <View style={[styles.map, isMine ? styles.mapMine : null]}>
        {/* Намёк на карту: две «улицы» за меткой. */}
        <View style={[styles.street, styles.streetH]} />
        <View style={[styles.street, styles.streetV]} />
        <PinIcon color={colors.error} dotColor={colors.onPrimary} />
      </View>
      <Text style={[styles.title, isMine ? styles.titleMine : null]}>
        Геолокация
      </Text>
      <Text
        style={[styles.coords, isMine ? styles.coordsMine : null]}
        selectable
        testID="location-coords"
      >
        {formatCoordinates(coords)}
      </Text>
      <PressableScale
        style={[styles.button, isMine ? styles.buttonMine : null]}
        onPress={() => {
          openInMaps(coords).catch(() => {});
        }}
        accessibilityRole="button"
        accessibilityLabel="Открыть в картах"
        testID="location-open"
      >
        <Text
          style={[styles.buttonText, isMine ? styles.buttonTextMine : null]}
        >
          Открыть в картах
        </Text>
      </PressableScale>
    </View>
  );
}

const createStyles = (c: Palette) =>
  StyleSheet.create({
    card: {
      width: 220,
    },
    map: {
      height: 96,
      borderRadius: 12,
      backgroundColor: c.bubbleTheirsInset,
      alignItems: 'center',
      justifyContent: 'center',
      overflow: 'hidden',
    },
    mapMine: {
      backgroundColor: c.bubbleMineInset,
    },
    street: {
      position: 'absolute',
      backgroundColor: c.mediaPlaceholder,
    },
    streetH: {
      left: 0,
      right: 0,
      top: 58,
      height: 8,
    },
    streetV: {
      top: 0,
      bottom: 0,
      left: 70,
      width: 8,
    },
    title: {
      marginTop: 8,
      fontSize: 15,
      fontWeight: '600',
      color: c.bubbleTheirsText,
    },
    titleMine: {
      color: c.bubbleMineText,
    },
    coords: {
      marginTop: 2,
      fontSize: 12,
      color: c.textSecondary,
    },
    coordsMine: {
      color: c.bubbleMineMuted,
    },
    button: {
      marginTop: 8,
      minHeight: 36,
      borderRadius: 18,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.primarySoft,
    },
    buttonMine: {
      backgroundColor: c.bubbleMineInset,
    },
    buttonText: {
      fontSize: 14,
      fontWeight: '600',
      color: c.primary,
    },
    buttonTextMine: {
      color: c.bubbleMineText,
    },
  });
