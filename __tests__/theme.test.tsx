import React from 'react';
import { StyleSheet } from 'react-native';
import ReactTestRenderer, { act } from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { __resetStore } from '../__mocks__/async-storage';
import {
  darkColors,
  isThemeMode,
  lightColors,
  resolvePalette,
} from '../src/theme/colors';
import { buildNavigationTheme } from '../src/theme/navigationTheme';
import { useTheme, useThemeStore } from '../src/theme/useTheme';
import { loadThemeMode, saveThemeMode } from '../src/services/ThemeService';
import ThemeSelector from '../src/components/ThemeSelector';
import MessageBubble from '../src/components/chat/MessageBubble';
import type { MessageItem } from '../src/components/chat/chatItems';

let mockScheme: 'light' | 'dark' | null = 'light';
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({
  __esModule: true,
  default: () => mockScheme,
}));

const storage = AsyncStorage as jest.Mocked<typeof AsyncStorage>;
const mounted: ReactTestRenderer.ReactTestRenderer[] = [];

beforeEach(() => {
  __resetStore();
  jest.clearAllMocks();
  mockScheme = 'light';
  useThemeStore.setState({ mode: 'system' });
});

// Unmount first, so resetting the store does not update a live tree.
afterEach(() => {
  act(() => {
    mounted.splice(0).forEach(renderer => renderer.unmount());
  });
});

const render = (element: React.ReactElement) => {
  let renderer!: ReactTestRenderer.ReactTestRenderer;
  act(() => {
    renderer = ReactTestRenderer.create(element);
  });
  mounted.push(renderer);
  return renderer;
};

const press = (renderer: ReactTestRenderer.ReactTestRenderer, id: string) =>
  act(() => {
    renderer.root.findByProps({ testID: id }).props.onPress();
  });

const bubbleBackground = (r: ReactTestRenderer.ReactTestRenderer, id: string) =>
  StyleSheet.flatten(r.root.findByProps({ testID: id }).props.style)
    .backgroundColor;

describe('palettes', () => {
  it('light keeps the current look, dark is a deep gray with a muted blue', () => {
    expect(lightColors.background).toBe('#FFFFFF');
    expect(lightColors.primary).toBe('#2196F3');
    expect(darkColors.background).toBe('#121212');
    expect(darkColors.primary).toBe('#3B82F6');
    expect(darkColors.isDark).toBe(true);
    expect(lightColors.isDark).toBe(false);
  });

  it('defines the same tokens in both palettes', () => {
    expect(Object.keys(darkColors).sort()).toEqual(
      Object.keys(lightColors).sort(),
    );
  });

  it('has dark navy own bubbles and dark gray peer bubbles', () => {
    expect(darkColors.bubbleMine).toBe('#1E3A8A');
    expect(darkColors.bubbleTheirs).toBe('#2A2A2E');
  });
});

describe('resolvePalette', () => {
  it('follows the system scheme in system mode', () => {
    expect(resolvePalette('system', 'dark')).toBe(darkColors);
    expect(resolvePalette('system', 'light')).toBe(lightColors);
    expect(resolvePalette('system', null)).toBe(lightColors);
  });

  it('ignores the system scheme when a mode is forced', () => {
    expect(resolvePalette('light', 'dark')).toBe(lightColors);
    expect(resolvePalette('dark', 'light')).toBe(darkColors);
  });

  it('only accepts the three modes', () => {
    expect(isThemeMode('system')).toBe(true);
    expect(isThemeMode('dark')).toBe(true);
    expect(isThemeMode('purple')).toBe(false);
    expect(isThemeMode(null)).toBe(false);
  });
});

describe('ThemeService', () => {
  it('is "system" on a fresh install', async () => {
    expect(await loadThemeMode()).toBe('system');
  });

  it('remembers the saved mode', async () => {
    await saveThemeMode('dark');
    expect(storage.setItem).toHaveBeenCalledWith('theme:mode', 'dark');
    expect(await loadThemeMode()).toBe('dark');
  });

  it('falls back to "system" for a corrupt value or a read error', async () => {
    await storage.setItem('theme:mode', 'neon');
    expect(await loadThemeMode()).toBe('system');

    storage.getItem.mockRejectedValueOnce(new Error('disk'));
    expect(await loadThemeMode()).toBe('system');
  });

  it('does not throw when saving fails', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    storage.setItem.mockRejectedValueOnce(new Error('disk full'));
    await expect(saveThemeMode('light')).resolves.toBeUndefined();
  });
});

describe('theme store', () => {
  it('hydrates the saved mode', async () => {
    await saveThemeMode('dark');
    await useThemeStore.getState().hydrate();
    expect(useThemeStore.getState().mode).toBe('dark');
  });

  it('applies a new mode at once and saves it', async () => {
    await useThemeStore.getState().setMode('light');
    expect(useThemeStore.getState().mode).toBe('light');
    expect(await loadThemeMode()).toBe('light');
  });
});

describe('useTheme', () => {
  const Probe = () => {
    const { colors, mode } = useTheme();
    return <>{`${mode}:${colors.background}`}</>;
  };
  const text = (r: ReactTestRenderer.ReactTestRenderer) =>
    r.toJSON() as unknown as string;

  it('picks the palette from the phone in system mode', () => {
    mockScheme = 'dark';
    expect(text(render(<Probe />))).toBe(`system:${darkColors.background}`);
  });

  it('switches when the mode changes', async () => {
    const renderer = render(<Probe />);
    expect(text(renderer)).toBe(`system:${lightColors.background}`);
    await act(async () => {
      await useThemeStore.getState().setMode('dark');
    });
    expect(text(renderer)).toBe(`dark:${darkColors.background}`);
  });
});

describe('ThemeSelector', () => {
  it('offers system, light and dark, with the current mode selected', () => {
    const renderer = render(<ThemeSelector />);
    const checked = (id: string) =>
      renderer.root.findByProps({ testID: id }).props.accessibilityState
        .checked;
    expect(checked('theme-system')).toBe(true);
    expect(checked('theme-light')).toBe(false);
    expect(checked('theme-dark')).toBe(false);
  });

  it('applies and saves the tapped mode', async () => {
    const renderer = render(<ThemeSelector />);
    await act(async () => {
      press(renderer, 'theme-dark');
    });
    expect(useThemeStore.getState().mode).toBe('dark');
    expect(storage.setItem).toHaveBeenCalledWith('theme:mode', 'dark');
    expect(
      renderer.root.findByProps({ testID: 'theme-dark' }).props
        .accessibilityState.checked,
    ).toBe(true);
  });
});

describe('navigation theme', () => {
  it('maps the palette to the navigation colors', () => {
    const dark = buildNavigationTheme(darkColors);
    expect(dark.dark).toBe(true);
    expect(dark.colors.background).toBe(darkColors.background);
    expect(dark.colors.card).toBe(darkColors.background);
    expect(dark.colors.text).toBe(darkColors.text);
    expect(dark.colors.primary).toBe(darkColors.primary);

    const light = buildNavigationTheme(lightColors);
    expect(light.dark).toBe(false);
    expect(light.colors.background).toBe(lightColors.background);
  });
});

describe('themed UI', () => {
  const item = (isMine: boolean): MessageItem =>
    ({
      type: 'message',
      key: isMine ? 'm' : 't',
      message: {
        id: isMine ? 'mine' : 'theirs',
        text: 'hello',
        senderId: 'x',
        timestamp: Date.now(),
      },
      isMine,
      isFirstInGroup: true,
      isLastInGroup: true,
    } as MessageItem);

  const bubbles = () => (
    <>
      <MessageBubble item={item(true)} peerName="A" animateIn={false} />
      <MessageBubble item={item(false)} peerName="A" animateIn={false} />
    </>
  );

  it('draws light bubbles in light mode', () => {
    const r = render(bubbles());
    expect(bubbleBackground(r, 'bubble-mine')).toBe(lightColors.bubbleMine);
    expect(bubbleBackground(r, 'bubble-theirs')).toBe(lightColors.bubbleTheirs);
  });

  it('draws dark bubbles in dark mode, and repaints when the mode changes', async () => {
    const r = render(bubbles());
    await act(async () => {
      await useThemeStore.getState().setMode('dark');
    });
    expect(bubbleBackground(r, 'bubble-mine')).toBe(darkColors.bubbleMine);
    expect(bubbleBackground(r, 'bubble-theirs')).toBe(darkColors.bubbleTheirs);
  });
});
