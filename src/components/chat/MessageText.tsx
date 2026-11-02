import React, { useMemo, useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import Markdown from 'react-native-markdown-display';
import { createMarkdownParser } from './markdown';
import { useTheme, useThemedStyles } from '../../theme/useTheme';
import type { Palette } from '../../theme/colors';

type MessageTextProps = {
  text: string;
  isMine: boolean;
};

const Spoiler = ({ text, isMine }: { text: string; isMine: boolean }) => {
  const styles = useThemedStyles(createStyles);
  const [revealed, setRevealed] = useState(false);
  return (
    <Text
      onPress={() => setRevealed(true)}
      accessibilityRole="button"
      accessibilityLabel={revealed ? text : 'Hidden text, tap to reveal'}
      testID="spoiler"
      style={
        revealed
          ? isMine
            ? styles.revealedMine
            : styles.revealedTheirs
          : styles.hidden
      }
    >
      {text}
    </Text>
  );
};

export default function MessageText({ text, isMine }: MessageTextProps) {
  const markdownit = useMemo(createMarkdownParser, []);
  const { colors } = useTheme();
  const color = isMine ? colors.bubbleMineText : colors.bubbleTheirsText;
  const inset = isMine ? colors.bubbleMineInset : colors.bubbleTheirsInset;
  const style = useMemo(
    () => ({
      body: { color, fontSize: 16, lineHeight: 21 },
      paragraph: { marginTop: 0, marginBottom: 0 },
      textgroup: { color },
      text: { color },
      code_inline: {
        color,
        backgroundColor: inset,
        borderWidth: 0,
      },
    }),
    [color, inset],
  );
  // Rendered inline (not as a View) so spoilers can nest inside paragraphs.
  const rules = useMemo(
    () => ({
      // A render rule, not a component.
      // eslint-disable-next-line react/no-unstable-nested-components
      spoiler: (node: { key: string; content: string }) => (
        <Spoiler key={node.key} text={node.content} isMine={isMine} />
      ),
    }),
    [isMine],
  );

  return (
    <Markdown markdownit={markdownit} style={style} rules={rules}>
      {text}
    </Markdown>
  );
}

const createStyles = (c: Palette) =>
  StyleSheet.create({
    // Same color as the background: unreadable (and unselectable) until tapped.
    hidden: {
      backgroundColor: c.spoiler,
      color: c.spoiler,
    },
    revealedMine: {
      backgroundColor: c.bubbleMineInset,
      color: c.bubbleMineText,
    },
    revealedTheirs: {
      backgroundColor: c.bubbleTheirsInset,
      color: c.bubbleTheirsText,
    },
  });
