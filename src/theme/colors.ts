// Две палитры. Все цвета интерфейса берутся отсюда (через `useTheme()`), так
// что экран никогда не хардкодит '#FFFFFF', и всё приложение следует
// выбранной теме.

export type Palette = {
  /** true для тёмной палитры (статус-бар, тема навигации). */
  isDark: boolean;
  background: string;
  /** Поля ввода, карточки, модалки: на ступень выше фона. */
  surface: string;
  /** Полоса ввода сообщения и другие спокойные панели. */
  surfaceMuted: string;
  text: string;
  textSecondary: string;
  /** Акцент: кнопки, ссылки, элементы своих сообщений. */
  primary: string;
  /** Акцентный цвет текста на чипе `primarySoft`. */
  primaryStrong: string;
  /** Подкрашенный акцентный фон (чипы дат, бейджи, разделители). */
  primarySoft: string;
  /** Текст и иконки поверх `primary` (и на действии свайпа). */
  onPrimary: string;
  /** Неактивная кнопка `primary`. */
  primaryDisabled: string;
  error: string;
  errorSoft: string;
  success: string;
  border: string;
  shadow: string;
  /** Подкраска поверх размытой (стеклянной) шапки чата, чтобы текст читался. */
  glass: string;
  /** Затемнение под модалками. */
  overlay: string;
  /** Второстепенное действие (архив) под сдвинутой строкой чата. */
  swipeAction: string;
  /** Подложка под иконкой файла или загружающейся миниатюрой. */
  mediaPlaceholder: string;
  /** Полноэкранный просмотр картинки. */
  viewerBackground: string;
  /** Спойлер до тапа: нечитаем на любом пузыре. */
  spoiler: string;

  bubbleMine: string;
  bubbleMineText: string;
  /** Время, размер файла и прочий тихий текст в своём пузыре. */
  bubbleMineMuted: string;
  /** Inline-код и раскрытые спойлеры в своём пузыре. */
  bubbleMineInset: string;
  /** Незаполненная часть прогресс-бара голосового сообщения. */
  bubbleMineTrack: string;
  bubbleTheirs: string;
  bubbleTheirsText: string;
  bubbleTheirsAccent: string;
  bubbleTheirsInset: string;
  bubbleTheirsTrack: string;
};

// Светлая — тот вид, который у приложения был всегда.
export const lightColors: Palette = {
  isDark: false,
  background: '#FFFFFF',
  surface: '#FFFFFF',
  surfaceMuted: '#F7FBFF',
  text: '#1C1C1E',
  textSecondary: '#8E8E93',
  primary: '#2196F3',
  primaryStrong: '#1565C0',
  primarySoft: '#E3F2FD',
  onPrimary: '#FFFFFF',
  primaryDisabled: '#90CAF9',
  error: '#D32F2F',
  errorSoft: '#FFEBEE',
  success: '#2E7D32',
  border: '#E3F2FD',
  shadow: '#0D47A1',
  glass: 'rgba(255,255,255,0.72)',
  overlay: 'rgba(0,0,0,0.5)',
  swipeAction: '#78909C',
  mediaPlaceholder: '#CFD8DC',
  viewerBackground: '#000000',
  spoiler: '#000000',

  bubbleMine: '#2196F3',
  bubbleMineText: '#FFFFFF',
  bubbleMineMuted: '#E3F2FD',
  bubbleMineInset: '#1976D2',
  bubbleMineTrack: 'rgba(255,255,255,0.35)',
  bubbleTheirs: '#E3F2FD',
  bubbleTheirsText: '#1C1C1E',
  bubbleTheirsAccent: '#1565C0',
  bubbleTheirsInset: '#BBDEFB',
  bubbleTheirsTrack: 'rgba(21,101,192,0.25)',
};

// Глубокие почти чёрные поверхности, приглушённый синий акцент, свои пузыри
// тёмно-синие, пузыри собеседника тёмно-серые.
export const darkColors: Palette = {
  isDark: true,
  background: '#121212',
  surface: '#1E1E1E',
  surfaceMuted: '#181818',
  text: '#E4E6EB',
  textSecondary: '#9A9AA2',
  primary: '#3B82F6',
  primaryStrong: '#93C5FD',
  primarySoft: '#1F2A3D',
  onPrimary: '#FFFFFF',
  primaryDisabled: '#1E3A5F',
  error: '#EF5350',
  errorSoft: '#3A1D1F',
  success: '#66BB6A',
  border: '#2A2A2E',
  shadow: '#000000',
  glass: 'rgba(18,18,18,0.72)',
  overlay: 'rgba(0,0,0,0.7)',
  swipeAction: '#455A64',
  mediaPlaceholder: '#2A2A2E',
  viewerBackground: '#000000',
  spoiler: '#000000',

  bubbleMine: '#1E3A8A',
  bubbleMineText: '#F1F5FF',
  bubbleMineMuted: '#B6C8F5',
  bubbleMineInset: '#2B4FA8',
  bubbleMineTrack: 'rgba(255,255,255,0.3)',
  bubbleTheirs: '#2A2A2E',
  bubbleTheirsText: '#E4E6EB',
  bubbleTheirsAccent: '#93C5FD',
  bubbleTheirsInset: '#3A3A40',
  bubbleTheirsTrack: 'rgba(147,197,253,0.3)',
};

/** Что выбирает пользователь: следовать телефону или принудительно одна палитра. */
export type ThemeMode = 'system' | 'light' | 'dark';

export const THEME_MODES: readonly ThemeMode[] = ['system', 'light', 'dark'];

export const isThemeMode = (value: unknown): value is ThemeMode =>
  typeof value === 'string' &&
  (THEME_MODES as readonly string[]).includes(value);

/** Палитра для режима; для 'system' учитывается собственная настройка телефона. */
export const resolvePalette = (
  mode: ThemeMode,
  systemScheme: 'light' | 'dark' | null | undefined,
): Palette => {
  if (mode === 'light') {
    return lightColors;
  }
  if (mode === 'dark') {
    return darkColors;
  }
  return systemScheme === 'dark' ? darkColors : lightColors;
};
