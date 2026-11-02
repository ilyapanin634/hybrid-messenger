import { MarkdownIt } from 'react-native-markdown-display';

// markdown-it's own `text` rule swallows "|" as ordinary text, so an inline
// rule never gets a chance to start at "||". Splitting finished text tokens
// in a core rule avoids that. A spoiler therefore lives inside one run of
// plain text: formatting nested in it (||**a**||) is not parsed.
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
  // Remote images would make the app fetch URLs it was sent: the app talks
  // only to XMTP.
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
