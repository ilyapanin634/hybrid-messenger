import { MarkdownIt } from 'react-native-markdown-display';

// Встроенное правило `text` в markdown-it проглатывает "|" как обычный текст,
// и inline-правило никогда не получит шанса начаться на "||". Поэтому
// готовые текстовые токены режем в core-правиле. Спойлер в итоге живёт внутри
// одного куска простого текста: вложенное форматирование (||**a**||) не разбирается.
const SPOILER = /\|\|(.+?)\|\|/g;

type Token = {
  type: string;
  content: string;
  children: Token[] | null;
};

type TokenConstructor = new (
  type: string,
  tag: string,
  nesting: number,
) => Token;

const splitSpoilers = (
  children: Token[],
  TokenClass: TokenConstructor,
): Token[] =>
  children.flatMap(child => {
    if (child.type !== 'text' || !child.content.includes('||')) {
      return [child];
    }
    const parts: Token[] = [];
    let last = 0;
    for (const match of child.content.matchAll(SPOILER)) {
      const index = match.index ?? 0;
      if (index > last) {
        const text = new TokenClass('text', '', 0);
        text.content = child.content.slice(last, index);
        parts.push(text);
      }
      const spoiler = new TokenClass('spoiler', '', 0);
      spoiler.content = match[1];
      parts.push(spoiler);
      last = index + match[0].length;
    }
    if (last === 0) {
      return [child];
    }
    if (last < child.content.length) {
      const text = new TokenClass('text', '', 0);
      text.content = child.content.slice(last);
      parts.push(text);
    }
    return parts;
  });

export const createMarkdownParser = () => {
  const parser = MarkdownIt({ typographer: true });
  // Удалённые картинки заставили бы приложение ходить по присланным URL, а оно
  // общается только с XMTP.
  parser.disable(['image']);
  parser.core.ruler.push(
    'spoiler',
    (state: { tokens: Token[]; Token: TokenConstructor }) => {
      for (const token of state.tokens) {
        if (token.type === 'inline' && token.children) {
          token.children = splitSpoilers(token.children, state.Token);
        }
      }
      return true;
    },
  );
  return parser;
};
