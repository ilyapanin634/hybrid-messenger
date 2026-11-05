# Hybrid Messenger — архитектура

`HybridMessenger` — чат-приложение на React Native 0.88.1 (React 19.3, TypeScript). При наличии интернета сообщения уходят через XMTP, без сети приложение должно переключаться на Bluetooth Mesh. Проект — один пакет, без монорепозитория и workspaces. Требуется Node `>= 22.11.0`.

Это «голое» приложение React Native CLI с установленными **Expo Modules** (`expo` ~58): они нужны, потому что `@xmtp/react-native-sdk` реализован как Expo-модуль. Expo managed workflow и Expo Go не используются. Babel работает с `babel-preset-expo`. Автолинковка Expo подключена в `android/settings.gradle`, `MainApplication.kt`/`MainActivity.kt` и в `Podfile` (`use_expo_modules!`, iOS 16.4).

## Команды

| Задача                         | Команда                                                                                                                                            |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dev-сервер Metro               | `npm start`                                                                                                                                        |
| Запуск на устройстве/эмуляторе | `npm run android` / `npm run ios` (для iOS сначала CocoaPods: `bundle install && bundle exec pod install`; настройки Bundler — в `.bundle/config`) |
| Тесты                          | `npm test`; один файл: `npx jest __tests__/MessengerService.test.ts`                                                                               |
| Линтер                         | `npm run lint` (ESLint, конфиг `@react-native`)                                                                                                    |
| Проверка типов                 | `npx tsc --noEmit` (отдельного npm-скрипта нет)                                                                                                    |
| Проверка форматирования        | `npx prettier --check .` (одинарные кавычки, завершающие запятые, `arrowParens: avoid`)                                                            |
| Сборка Android                 | `cd android && ./gradlew assembleDebug`                                                                                                            |

`./gradlew clean` запускайте **отдельной** командой. Вызов `./gradlew clean assembleDebug` одной строкой падает: `clean` удаляет prefab-артефакты op-sqlite, которые нужны этой же сборке.

CI и pre-commit хуков в проекте нет. Перед коммитом запускайте вручную линтер, `npx tsc --noEmit` и тесты.

## Пропатченная зависимость

Файл `patches/@xmtp+react-native-sdk+5.7.0.patch` применяется `patch-package` из скрипта `postinstall`. Он исправляет две проблемы на Android:

- Добавляет `buildFeatures { buildConfig = true }`: AGP 9 убрал глобальный флаг `android.defaults.buildfeatures.buildconfig`.
- Разбивает `XMTPModule.definition()` на `definitionPart1..8()`. С expo-modules-core 58 единый метод превышает лимит JVM в 64 КБ на метод («Method too large»).

SDK закреплён ровно на версии `5.7.0`, чтобы патч продолжал применяться. При обновлении SDK патч нужно перегенерировать или удалить. Ветка 8.x — переписанный TurboModule без Expo и с другим API.

## Архитектура

### Точка входа и навигация

Цепочка запуска: `index.js` → `App.tsx`.

- `index.js` первым делом импортирует `react-native-get-random-values` — он должен загрузиться раньше любого модуля, импортирующего `ethers`. Там же регистрируется фоновый обработчик notifee.
- `App.tsx` строит `SafeAreaProvider` → `NavigationContainer` → native-stack навигатор с `headerShown: false`. Каждый экран рисует собственный заголовок внутри `SafeAreaView`.
- `src/navigation/types.ts` содержит `RootStackParamList` (`Onboarding`, `ChatList`, `Chat { chatId }`, `AddContact`, `CreateGroup`, `Profile`, `Settings`). Новые маршруты добавляются сюда и регистрируются в `App.tsx`.

### Рендеринг списков

- `ChatScreen` выбирает из стора только свой чат и его сообщения: сообщение в другом чате не вызывает перерисовку.
- `MessageBubble` обёрнут в `React.memo` с компаратором по объекту сообщения и флагам (`buildChatItems` каждый раз создаёт новые объекты элементов).
- Строки `ChatListScreen` — мемоизированный `ChatRow` со стабильными колбэками.
- Оба списка построены на **`@shopify/flash-list` v2** (`FlashList`, переиспользует view строк). v2 требует New Architecture (она включена) и не принимает `estimatedItemSize`: размеры строк измеряются автоматически. Это важно, потому что высота пузырей (markdown, изображения, голосовые) и строк чатов (зависит от системного размера шрифта) не фиксирована.
- Список сообщений `inverted` (в v2 это по-прежнему поддерживается, см. «Пагинация сообщений») и задаёт `getItemType` = `item.type`, чтобы чипы дат и пузыри переиспользовались раздельно.
- Пропсы окна FlatList (`initialNumToRender`, `windowSize`, `removeClippedSubviews`) удалены: FlashList их не использует. Ссылка на список имеет тип `FlashListRef`.

### Первый запуск (онбординг)

- `App.tsx` до первого рендера читает флаг через `isOnboardingDone()` (до этого возвращает `null`, поэтому новый пользователь не видит мелькания списка чатов) и выставляет `initialRouteName` в `Onboarding` или `ChatList`.
- `OnboardingScreen` рассказывает о приложении (децентрализованное, зашифрованное, XMTP онлайн / Bluetooth Mesh офлайн), показывает адрес кошелька с кнопкой «Скопировать». `getWalletAddress()` создаёт кошелёк при самом первом запуске, так что к моменту показа экрана адрес уже есть. Кнопка «Начать работу» сохраняет флаг и делает `navigation.reset` на `ChatList`. Ошибка записи флага переход не блокирует.
- `src/services/OnboardingService.ts` — обёртка над `@react-native-async-storage/async-storage` (v3: экспорт по умолчанию с `getItem`/`setItem`/`removeItem`), ключ `onboarding:done`. Ошибка чтения трактуется как «не пройден».
- **В AsyncStorage хранятся только этот флаг, режим темы (`theme:mode`, см. «Темы»), отметка синхронизации истории (`history:synced`, см. `HistorySyncState`) и сроки автоудаления (`privacy:retentionDays`, `privacy:mediaRetentionDays`, см. `RetentionService`).** Ключи и seed-фраза лежат в keychain.
- `AccountService.signOut` вызывает `resetOnboarding()`, после чего `ProfileScreen` сбрасывает навигацию на `Onboarding`: новая личность получает собственный приветственный экран. Пользователь, обновившийся с версии без флага, увидит приветствие один раз.

### Темы (светлая / тёмная)

- Все цвета берутся из `Palette` в `src/theme/colors.ts`:
  - `lightColors` — исходный вид приложения;
  - `darkColors` — фон `#121212`, приглушённый синий акцент `#3B82F6`, свои пузыри тёмно-синие `#1E3A8A`, пузыри собеседника тёмно-серые `#2A2A2E`;
  - `glass` — полупрозрачный оттенок заголовка: `rgba(255,255,255,0.72)` / `rgba(18,18,18,0.72)`.
- Обе палитры обязаны определять одинаковый набор токенов (это проверяет тест): новый токен добавляется в тип `Palette` и в обе палитры.
- `ThemeMode` — `'system' | 'light' | 'dark'`; палитру выбирает `resolvePalette(mode, systemScheme)`.
- `src/theme/useTheme.ts` содержит:
  - Zustand-стор `useThemeStore` (`mode`, `hydrate()`, `setMode()` — применяет режим сразу, затем сохраняет);
  - хук `useTheme()` (`{ colors, isDark, mode, setMode }`; в режиме `system` читает `useColorScheme()` и следует за телефоном на лету);
  - `useThemedStyles(createStyles)` — пересобирает `StyleSheet` экрана только при смене палитры.
- Шаблон нового компонента: `const createStyles = (c: Palette) => StyleSheet.create({...})`, затем `const styles = useThemedStyles(createStyles)`. Цвета, нужные прямо в JSX-пропсах (иконки, `placeholderTextColor`, `ActivityIndicator`), берутся из `useTheme().colors`.
- Режим сохраняет `src/services/ThemeService.ts` в AsyncStorage под ключом `theme:mode`. Отсутствующее или некорректное значение, как и ошибка чтения, означает `system`; неудачная запись теряет только выбор пользователя.
- `App.tsx` дожидается `useThemeStore.getState().hydrate()` вместе с `isOnboardingDone()` до первого рендера, поэтому у пользователя тёмной темы не бывает светлой вспышки.
- `NavigationContainer` получает `buildNavigationTheme(colors)` (`src/theme/navigationTheme.ts`, на основе `DefaultTheme`/`DarkTheme`); `contentStyle` стека и `barStyle` у `StatusBar` следуют палитре; `ChatScreen` передаёт в эмодзи-пикер `theme`, построенную по палитре.
- `ThemeSelector` (`src/components/ThemeSelector.tsx`) — переключатель в `ProfileScreen`.
- Намеренно не тематизированы: цвета аватаров в `chatItems.ts` (`AVATAR_COLORS`, текст на них — `onPrimary`) и просмотрщик изображений, который чёрный в обеих темах. Старые константы `src/components/chat/theme.ts` удалены.

### Экраны (`src/screens/`)

Экраны читают состояние через Zustand-стор. `ChatScreen` отправляет сообщения через `MessengerService` — никогда напрямую через стор или транспорт.

- **`ProfileScreen`**: адрес кошелька с кнопкой копирования (`expo-clipboard`); статус онлайн/офлайн из `useIsOnline`; раздел «Оформление» с сегментным переключателем `ThemeSelector` (Как в системе / Светлая / Тёмная); «Показать Seed-фразу» в модальном окне — 12 слов открываются только по второму нажатию и удаляются из состояния при закрытии; кнопка «Настройки: приватность и экспорт» открывает `Settings`; «Выйти» за подтверждением деструктивного действия — вызывает `AccountService.signOut`, затем сбрасывает навигацию на `ChatList`.
- **`ChatListScreen`**: иконка профиля в заголовке открывает `Profile`, иконка группы (`GroupIcon`, `create-group-button`) — `CreateGroup`, кнопка «+» — `AddContact`. Строка группы показывает аватар `GroupIcon` и «N участников» рядом с названием (`components/chat/groupLabels.ts`: `membersLabel` склоняет по правилам русского языка, `groupSize` = участники + вы). Saved Messages всегда сверху и отмечено иконкой закладки. Вкладки «Чаты | Архив (n)» фильтруют по `Chat.isArchived`. **Поиск:** над вкладками строка поиска (`SearchIcon` из View, `TextInput` с `testID="chat-search-input"`, своя кнопка ✕ — на Android у поля нет встроенной). Список фильтруется сразу при вводе через `filterChats` (`components/chat/chatSearch.ts`): по имени чата или превью последнего сообщения (`lastMessage`), без учёта регистра (`toLocaleLowerCase`, работает и для кириллицы), с обрезкой пробелов; порядок сохраняется, так что найденное Saved Messages остаётся сверху. Поиск идёт внутри открытой вкладки и только по данным в памяти — SQLite не трогается, полнотекстового поиска по истории нет. Если совпадений нет, показывается «Ничего не найдено». Каждая строка, кроме Saved Messages, — `SwipeableRow`. Долгое нажатие открывает меню: «Закрепить» / «Открепить» и архивирование или возврат из архива. У закреплённого чата рядом с именем стоит 📌 (`pin-icon-<id>`).
- **`ChatScreen`**: под именем (ник из адресной книги, если он есть) показывает `peerAddress` чата: адрес остаётся виден, потому что ник локальный и ничего не доказывает. У закреплённого чата перед именем стоит 📌 (`chat-pin-icon`), и у групп тоже. В заголовке — кнопка-«глаз» скрытого режима. В строке ввода — кнопка эмодзи (открывает `rn-emoji-keyboard` и дописывает эмодзи в черновик) и кнопка 📎 с меню Фото / Видео / Файл / Геолокация. В групповом чате вместо адреса в заголовке — название группы и «N участников»; нажатие на заголовок открывает `GroupMembersSheet` (сначала «Вы», затем адреса всех участников).
- **`AddContactScreen`**: поля «Имя (Никнейм)» и «Адрес кошелька (0x... или ENS)». Адрес проверяется локально (`normalizePeerAddress`); имя на `.eth` уходит в `EnsService.resolveEnsName`, а найденный адрес показывается в `Alert` на подтверждение (на Android касание мимо окна равно отказу). Ник необязателен: для ENS им становится само имя (если у адреса ещё нет ника: уже заданный не перезаписывается), без ника запись в `contacts` не создаётся и чат называется коротким адресом. Если чат с этим адресом уже есть, он открывается, а ник его переименовывает. Если человек ушёл с экрана во время поиска ENS (ref `left`), подтверждения и перехода не будет. Форма и список лежат в `ScrollView` с `keyboardShouldPersistTaps="handled"` (иначе первый тап только закроет клавиатуру), а `KeyboardAvoidingView` работает с `padding` на обеих платформах: Android в режиме edge-to-edge, и клавиатура закрыла бы строку внизу. `KeyboardAvoidingView` только сжимает `ScrollView`, поэтому `ContactList` сообщает экрану положение редактируемой строки (`onEditingRow`), а экран прокручивает к ней сразу и ещё раз в `onLayout` у `ScrollView`, когда клавиатура его сжала; таймеры не нужны.
- **`ContactList`** (`src/components/ContactList.tsx`, под формой `AddContactScreen`; пустая книга не рисуется): контакты по алфавиту, у каждого «Изменить» и «Удалить». Ник правится прямо в строке (`Alert.prompt` есть только на iOS); пустой ник сохранить нельзя, при ошибке правка не закрывается. Удаление — за подтверждением, текст которого обещает, что чат и сообщения останутся. Ref `busy` защищает от двойного нажатия. Строки получают `key={address}`, черновик принадлежит контакту.
- **`SettingsScreen`** (открывается из профиля):
  - секция «Приватность»: сегментный переключатель «Автоудаление сообщений» — 7 дней / 30 дней / Никогда (`RETENTION_OPTIONS`). Выбор срока сначала подтверждается (`Alert` «Сообщения старше N дней будут удалены… Вернуть их будет нельзя»), затем `saveRetentionDays`, `runRetentionCleanup` и `useChatStore.getState().hydrate()`, чтобы удалённое пропало и с экрана. «Никогда» сохраняется без подтверждения и ничего не удаляет. Под переключателем — пояснение, что удаляется только на этом телефоне;
  - секция «Данные и хранилище» (`components/settings/DataStorageSection.tsx`, переключатель сроков `RetentionSelector` общий с «Приватностью», стили разделов — `settingsStyles.ts`):
    - **Память:** размеры фото, видео, голосовых, файлов и базы сообщений (`DatabaseService.getStorageUsage`, считаются при открытии экрана и после очистки);
    - кнопка «Очистить кэш медиа» за подтверждением (`clearMediaCache`): удаляет файлы, тексты остаются;
    - «Удалять медиа старше» — 7 дней / 30 дней / Никогда, выбор срока подтверждается, «Никогда» сохраняется сразу;
    - **Трафик за эту сессию** (`TrafficService`);
    - после очистки стор обновляется точечно (`forgetMediaFiles`), а не через `hydrate()`, чтобы прокрученные страницы чатов не выпали из памяти. Голосовое перед очисткой останавливается: его файл может быть среди удалённых;
  - секция «Резервная копия»: кнопка «Экспортировать данные (JSON)». Перед экспортом `Alert` с предупреждением «Файл не зашифрован. Передавайте его только безопасным способом.» (`EXPORT_WARNING`, оно же постоянно показано под кнопкой). Ошибка экспорта — общей фразой, без текста исключения;
  - ref `busy` не даёт двойным нажатием запустить второй экспорт или вторую очистку.
- **`CreateGroupScreen`**: поле названия группы (до 64 символов) и список контактов с круглыми чекбоксами. Контакты берутся из стора один раз (`groupCandidates`: чаты 1:1 с `peerAddress`, без групп, демо-чатов и Saved Messages, без повторов по адресу). Кнопка «Создать · N участников» активна, когда есть название и выбран хотя бы один человек; ref `submitting` защищает от двойного нажатия. Экран вызывает `MessengerGroups.createGroup` и заменяет себя новым чатом через `navigation.replace`. Показываются только тексты `GroupCreateError`, любая другая ошибка — общей фразой.

#### Кнопки, тактильный отклик, переходы

- **Кнопки** — `PressableScale` (`src/components/PressableScale.tsx`). Он используется везде, где раньше был `TouchableOpacity`, а также для кнопки воспроизведения голосового и действия свайпа. Это `Pressable`, анимированный Reanimated: при нажатии сжимается до `PRESSED_SCALE` (0.95) и тускнеет до `PRESSED_OPACITY` (0.7) (`withTiming` на нажатие, `withSpring` на возврат), всё на UI-потоке. Принимает пропсы `Pressable` плюс `pressedScale`/`pressedOpacity` (строки чатов используют 0.98 / 0.85). Переданный `style` должен быть обычным стилем, а не функцией.
- Пузыри (`MessageBubble`), миниатюра изображения и полноэкранный просмотрщик остаются обычными `Pressable`: это контент, а не кнопки.
- **Тактильный отклик:** `hapticLight()` (`src/services/Haptics.ts`, `react-native-haptic-feedback` `impactLight`; учитывает системную настройку, при необходимости откатывается на вибрацию, никогда не бросает исключений) срабатывает при отправке текста, файла или голосового и при долгом нажатии на пузырь (перед меню удаления).
- **Открытие чата** — выезд справа: `App.tsx` передаёт экрану `Chat` `CHAT_SCREEN_OPTIONS` = `{ animation: 'slide_from_right', animationDuration: 280 }`. Это собственный нативный переход native-stack. Reanimated не умеет управлять переходами native-stack, поэтому используется только для эффекта нажатия кнопок.

#### Стеклянный заголовок и поле ввода чата

- Заголовок `ChatScreen` — `SafeAreaView` (`edges` top/left/right, `testID="chat-header"`), абсолютно спозиционированный поверх верхней части списка. Его заполняет `BlurView` (`@react-native-community/blur`, `blurType` light/dark по теме, `blurAmount` 20, `reducedTransparencyFallbackColor` = фон), фоном служит полупрозрачный токен палитры `glass`; сообщения прокручиваются под ним.
- Собственный `SafeAreaView` экрана больше не учитывает верхний край. Заголовок сообщает свою высоту (`onLayout`), и список резервирует столько же места над самым старым сообщением с помощью спейсера `ListFooterComponent` (список инвертирован, поэтому footer находится сверху).
- **Поле ввода:** высота 52 px (`INPUT_HEIGHT`), полностью скруглённое, фон `surface`, тонкая рамка и мягкая тень (`shadowColor: c.shadow`, opacity 0.1 в светлой / 0.4 в тёмной теме, `elevation: 3`), шрифт 17. У панели ввода больше нет верхней границы.

Стили каждого файла — функция `createStyles = (c: Palette) => StyleSheet.create({...})` в конце файла, подключаемая через `useThemedStyles(createStyles)`. Экраны и компоненты никогда не задают цвета литералами.

### Компоненты чата (`src/components/chat/`)

Базовые элементы экрана чата:

- **`chatItems.ts`** — чистая логика раскладки. `buildChatItems` вставляет чип даты на каждый календарный день («Today», «Yesterday», «October 12») и группирует подряд идущие сообщения одного отправителя. Там же `formatTime` (HH:MM) и `avatarColor`/`avatarLetter` (FNV-1a хеш адреса, вычисляется локально).
- **`MessageBubble`** рисует пузырь: более острый угол со стороны отправителя, пружинное появление (`Animated.spring`, native driver) только для сообщений, пришедших при открытом чате, строка времени и аватар на последнем пузыре группы собеседника.
- **`MessageStatusIcon`** рисует отметки из View (часы = pending, одна точка = sent/mesh, две точки = read, красный «!» = failed) и не требует шрифта иконок.
- Цвета здесь больше не определяются — см. «Темы».

**Автопрокрутка.** `ChatScreen` прокручивает список (`listRef.scrollToOffset({ offset: 0 })`, так как список инвертирован; FlashList превращает это в `ScrollView.scrollTo({ x: 0, y: 0 })` своего внутреннего ScrollView) по `onContentSizeChange` только если пользователь находится у нижнего края, то есть `contentOffset.y < NEAR_BOTTOM_PX` (или только что отправил сообщение). На обеих платформах используется `KeyboardAvoidingView behavior="padding"`, потому что Android работает в режиме edge-to-edge.

В `src/components/chat/` также реализованы функции уровня сообщения:

- **`MessageText`** рендерит текст через `react-native-markdown-display`: `**жирный**`, `*курсив*` и `||спойлер||` (чёрная плашка до нажатия, после нажатия остаётся открытой). Парсер markdown-it собирается в `markdown.ts`. Правило `text` в markdown-it поглощает `|`, поэтому спойлеры вырезаются из готовых текстовых токенов в core-правиле. Как следствие, спойлер — только простой текст (`||**a**||` внутри не разбирается). Правило `image` отключено: полученное `![](https://…)` не должно заставлять приложение загружать URL.
- **`MessageBubble`** — это `Pressable`; `onLongPress` открывает `MessageActionsSheet` (`components/chat/MessageActionsSheet.tsx` на основе общего `components/BottomSheet.tsx`: `Modal`, выезжающий снизу поверх цвета `overlay`, закрывается касанием затемнения или кнопкой «назад») — **одинаково на iOS и Android**. В нём ряд реакций (`REACTION_EMOJIS` = ❤️ 👍 🔥 😂 😮, ваша текущая подсвечена), под ним «Удалить» и «Отмена». Любой выбор сначала закрывает меню. Нативные меню не умеют рисовать ряд эмодзи, поэтому `showMessageMenu` удалён. Открытое сообщение `ChatScreen` хранит в `menuFor`.
- **Голосовые сообщения.** В `ChatScreen` рядом с кнопкой эмодзи есть кнопка 🎤:
  - первое нажатие начинает запись (кнопка превращается в красный таймер «● 0:07»), второе — останавливает и отправляет;
  - по достижении `MAX_VOICE_MS` (2 мин) запись останавливается и отправляется сама;
  - запись короче `MIN_VOICE_MS` (0.5 с) отбрасывается; уход из чата отменяет запись;
  - запись отправляется через `MessengerService.sendMediaMessage` как обычный файл и проходит те же проверки размера (больше 100 КБ офлайн → ошибка Bluetooth; больше 700 КБ → ошибка XMTP), после чего временный файл удаляется;
  - `VoiceMessage` (используется `MediaContent` для `mediaKind: 'audio'`) рисует кнопку play/pause, полосу прогресса и `m:ss` (`pos / total`, пока эта запись является текущей в плеере).
- **`MediaContent`** рисует вложение: изображение — миниатюра 220 px, по нажатию открывается полноэкранный `Modal`-просмотрщик; видео — `VideoMessage`; остальное (документы) — иконка файла из View с именем и размером (`formatFileSize`). Документы из чата пока не открываются. Долгое нажатие на пузырь работает и на миниатюре. Подпись (`message.text`) выводится под вложением.
- **Заглушка «Файл удален».** Сообщение с `mediaKind`, но без `mediaUrl` — вложение, файл которого удалён автоудалением или очисткой кэша: `MediaContent` рисует плашку `media-removed`, подпись и реакции остаются. Поэтому `MessageBubble` проверяет наличие вложения через `mediaUrl || mediaKind`, а не только `mediaUrl`. Если файл стёрли мимо приложения, ссылка на него есть, а файла нет: при ошибке миниатюры, голосового или плеера `MediaContent` проверяет диск (`fileExists`) и показывает ту же плашку. Сама по себе ошибка показа ничего не значит: файл может быть в неподдерживаемом формате.
- **`VideoMessage`** — карточка с иконкой ▶, именем и размером; нажатие открывает полноэкранный плеер `react-native-video` с кнопками Play/Pause и ✕. Кадра-превью **нет намеренно**: настоящий плеер в каждой строке держал бы декодер, а FlashList ещё и переиспользует строки. Плеер существует, только пока открыт `Modal`, запускается сразу, останавливает голосовое, а в конце видео перематывается в начало и встаёт на паузу. Файл не удалён, но не воспроизводится — текст «Не удалось воспроизвести видео».
- **`messageMenu.ts`**: `showAttachMenu` (Фото / Видео / Файл / Геолокация, `ATTACH_ORDER`/`ATTACH_LABELS`) — нативный `ActionSheetIOS`, **только на iOS**. Android-алерт вмещает не больше трёх кнопок, поэтому на Android `ChatScreen` показывает те же четыре пункта в `MessageActionsSheet` без ряда реакций (`attachSheetOpen`). Там же `showChatMenu({ archived, pinned, onToggleArchive, onTogglePin })` (Закрепить / Открепить, Архивировать / Вернуть из архива): `ActionSheetIOS` на iOS, `Alert` на Android (вместе с «Отмена» это ровно три кнопки, предел алерта). «Геолокация» вызывает `getCurrentLocation()` и отправляет `encodeLocation(coords)` через `MessengerService.sendMessage`; `LocationPermissionError`/`LocationUnavailableError` показываются в `Alert` «Геолокация не отправлена» со своим текстом, остальные ошибки — общей фразой. Защита `attaching` общая с файлами.
- **Реакции.** `ReactionPills` (под пузырём, над строкой времени) рисует по кружку на каждый эмодзи, с числом, если его выбрали больше одного человека. Ваша реакция подсвечена (`primarySoft`, рамка `primary`); нажатие на кружок ставит или снимает вашу реакцию этим эмодзи. Данные и правила — в `store/reactions.ts` и `MessengerReactions.ts`.
- **Геолокация.** Сообщение, весь текст которого — `[LOCATION:lat:lon]` (`parseLocation`) и у которого нет файла, рисуется карточкой `LocationCard` вместо `MessageText`: «карта» из View с `PinIcon`, подпись «Геолокация», координаты (их можно выделить) и кнопка «Открыть в картах» (`openInMaps`). Картинки карты **нет намеренно** (см. `LocationService`). В списке чатов такое сообщение показывается как «📍 Геолокация» (`messagePreview.ts`).
- **Группы в чате.** В групповом чате у пузырей собеседников свой аватар отправителя (`message.senderId`), а над первым пузырём серии — ник отправителя из адресной книги или короткий адрес, цветом его аватара (`author-<id>`). `GroupMembersSheet` тоже показывает ники. `MessageBubble` принимает `isGroup` и `onReact`.
- **`SwipeableRow`** сдвигает строку чата влево и открывает одно действие. Реализован на `PanResponder` без библиотеки жестов; решение «открыто/закрыто» принимает чистая функция `settleAfterSwipe`.
- **`HeaderIcons.tsx`** рисует из View «глаз» (скрытый режим; перечёркнутый = включён) и закладку — так же, как `MessageStatusIcon`.

### Пагинация сообщений

- После `hydrate()` стор держит по каждому чату только последние `MESSAGE_PAGE_SIZE` (50) сообщений, а не всю историю.
- `hasMoreMessages[chatId]` показывает, есть ли в SQLite более старые сообщения (полная страница означает «возможно, есть»).
- `loadOlderMessages(chatId)` загружает следующую страницу с `offset = число сообщений уже в памяти` и добавляет её в начало. Дубликаты по id отбрасываются; вызов во время уже идущей загрузки или после неполной страницы ничего не делает; состояние загрузки — `loadingOlder`.
- Offset учитывает только сообщения, **уже записанные в SQLite**. Оптимистичное сообщение, которое ещё сохраняется, есть в памяти, но не на диске, поэтому `loadOlderMessages` вычитает такие сообщения (множество `unsaved` в сторе); удаление обновляет оба места.
- `ChatScreen` рендерит `buildChatItems(messages).reverse()` в `inverted` `FlashList`, так что «конец» списка — самое старое загруженное сообщение, и `onEndReached` (порог 0.5) вызывает `loadOlderMessages`.
- Список в памяти растёт с каждой прокрученной назад страницей и не обрезается.
- Ограничения:
  - `flushPendingMessages` видит только то, что в памяти, поэтому сообщение со статусом `failed`/`mesh`, которое старше последних 50 в своём чате, не будет повторно отправлено, пока его не прокрутят в память;
  - превью в списке чатов берётся из `chats.lastMessage` в SQLite, его это не затрагивает.

### Стор (`src/store/useChatStore.ts`)

Единственный Zustand-стор. Он же определяет типы `Chat` (с необязательным `peerAddress`), `Message` и `MessageStatus`. Содержит также `deleteMessage`, `markChatRead` и флаг `hiddenRead` (см. «Поток данных и тонкие места»).

### Сервисы

#### `VoiceService` (`src/services/VoiceService.ts`)

- Запись через `react-native-audio-recorder-player` (Nitro-модуль). Его сгенерированный нативный код рассчитан на `react-native-nitro-modules` 0.29, поэтому эта зависимость закреплена ровно на `0.29.8`: с 0.37 сборка падает («Unresolved reference 'updateNative'»). При обновлении аудиобиблиотеки проверьте закрепление заново.
- `react-native-video` закреплён на `6.19.3`: ветка 7 построена на Nitro и потребовала бы другой версии `react-native-nitro-modules`, чем та, что закреплена выше.
- `AndroidManifest.xml` удаляет `WRITE_EXTERNAL_STORAGE` (`tools:node="remove"`): аудиобиблиотека и `expo-file-system` объявляют его с конфликтующими `maxSdkVersion`, а приложение хранит всё в собственном хранилище.
- `startRecording({onTick,onLimit})` запрашивает `RECORD_AUDIO` на Android (отказ бросает `VoicePermissionError`; iOS спрашивает сам по `NSMicrophoneUsageDescription`) и пишет моно AAC, 22.05 кГц, 32 кбит/с (~4 КБ/с) в `<documentDirectory>/media/recording.m4a`. Путь передаётся рекордеру как обычный путь без `file://`.
- `stopRecording()` возвращает `PickedMedia` (`audio/mp4`, `kind: 'audio'`) или null.
- **Длительность хранится в имени файла**: `voice-<startMs>-<durationMs>ms.m4a` (`voiceFileName` / `parseVoiceDuration`). Так она переживает передачу через XMTP (который не передаёт длительность) и не требует отдельной колонки в БД. У прочих аудиофайлов длительность появляется после начала воспроизведения.
- Также экспортируются `cancelRecording()`, `formatDuration()`, `isRecording()`.
- Повторный `startRecording`, пока предыдущий ещё запускается, бросает «Already recording». `cancelRecording()` во время запуска заставляет запуск закрыть рекордер и бросить «Recording was cancelled» — так микрофон не остаётся открытым после ухода из чата.
- `ChatScreen` дополнительно игнорирует нажатия на микрофон, пока запуск не завершён, и прекращает запись и воспроизведение, когда `AppState` становится `background`.

#### `VoicePlayer` (`src/services/VoicePlayer.ts`)

Небольшой zustand-стор (`usePlayer`: `uri`, `playing`, `positionMs`, `durationMs`) плюс `togglePlayback(uri)` (старт / пауза / продолжение; запуск одного останавливает другое, так что играет только одна запись) и `stopPlayback()`. Слушатели воспроизведения и окончания воспроизведения регистрируются один раз, при первом использовании. Позиции — в миллисекундах.

#### `IPFSService` (`src/services/IPFSService.ts`)

Передача больших файлов: больше 700 КБ и до `MAX_IPFS_FILE_BYTES` = 10 МБ (файл целиком держится в памяти).

- `uploadEncryptedFile(uri, size)`:

  1. читает файл и шифрует его через `encryptBytes` (AES-256-GCM на `@noble/ciphers`, для каждого файла новый случайный 32-байтовый ключ и 12-байтовый nonce; `data = nonce | ciphertext+tag`);
  2. пишет шифротекст во временный файл в `cacheDirectory` (`fetch` в RN загружает данные из URI);
  3. отправляет его multipart-запросом POST на `<apiUrl>/add?cid-version=1&pin=true`;
  4. удаляет временный файл и возвращает `{ cid, key }` (key — 64 hex-символа без `0x`).

  Ключ на узел никогда не отправляется.

- `downloadDecryptedFile({cid,key}, maxBytes)` выполняет GET `<gatewayUrl>/<cid>`. Ответ **без `content-length`** отклоняется (RN `fetch` не умеет стримить, и тело неизвестного размера буферизовалось бы без ограничений), как и ответ больше `maxBytes` + 28 байт (проверяется и по `content-length`, и по фактической длине). Затем файл расшифровывается; подменённый или повреждённый файл не проходит проверку GCM-тега и даёт одну общую ошибку.
- `isValidCid` (только CIDv0 `Qm…` в base58 или CIDv1 base32 `b…`, чтобы CID не мог внедрить путь или query) и `isValidFileKey` проверяют данные в обоих направлениях.
- Значения по умолчанию:
  - `IPFS_API_URL` = `https://ipfs.infura.io:5001/api/v0` — **требует ключ проекта Infura**; без него загрузка падает с HTTP 401, и сообщение получает статус `failed`;
  - `IPFS_GATEWAY_URL` = `https://dweb.link/ipfs` — только чтение, ключ не нужен.
- `configureIPFS({ apiUrl?, gatewayUrl?, authorization? })` меняет эти значения (только https). `authorization` отправляется заголовком `Authorization` только на узел загрузки и хранится только в памяти; пока его ничто не устанавливает.
- Ошибки содержат только HTTP-статус.
- `ipfs-http-client` **не используется**: он устарел (заменён Helia) и зависит от Node-стримов, которые не работают под Hermes. Вместо него HTTP RPC узла (`/api/v0/add`) вызывается через `fetch`.

#### `IPFSFileCodec` (`src/services/IPFSFileCodec.ts`)

Тип контента XMTP `hybridmessenger.app/ipfs-file:1.0` = `{ cid, key, name, mime, size }`, регистрируется в `Client.create({ codecs })` рядом с `HybridTextCodec`. `decode` проверяет каждое поле (формат CID и ключа, name ≤ 255, mime ≤ 129, size — положительное целое). `fallback` — `Файл «name» (зашифрован, IPFS)`, без ключа.

#### `NotificationService` (`src/services/NotificationService.ts`)

Локальные уведомления через `@notifee/react-native`, без push-сервера.

- `initNotifications()` запрашивает разрешение (Android 13+ / iOS) и создаёт Android-канал `messages` (HIGH, `visibility: PRIVATE`). Вызывается из `startServices`, пока приложение на переднем плане; вызов общий для параллельных обращений, никогда не бросает исключений и повторяется после неудачи.
- `notifyNewMessage(chatId, name)` ничего не делает, пока `AppState.currentState === 'active'`. Иначе показывает **только заголовок** «Новое сообщение от <name>» (из имени удаляются управляющие символы, длина обрезается до 64) **без текста**: текст сообщения никогда не попадает в уведомление.
- Одно уведомление на чат (`id: chat-<chatId>`, более новое заменяет старое). Нажатие открывает приложение (но не сам чат). Никогда не бросает исключений.
- `registerNotificationBackgroundHandler()` (вызывается в `index.js`) регистрирует пустой `onBackgroundEvent`, которого требует notifee.
- **Ограничение:** `MessengerService` останавливает XMTP и Bluetooth при уходе приложения в фон, поэтому на практике уведомление появляется только для сообщений, пришедших за мгновение до этого или пока iOS в состоянии `inactive`, но не когда приложение закрыто или приостановлено. Для настоящей фоновой доставки понадобится foreground service на Android (на iOS аналога без push нет).

#### `HistorySyncState` (`src/services/HistorySyncState.ts`)

Ключ AsyncStorage `history:synced` = адрес в нижнем регистре, чья история XMTP уже загружена на это устройство (`isHistorySynced`, `markHistorySynced`, `resetHistorySync`; никогда не бросают исключений). `AccountService.signOut` очищает его.

#### `MeshRelayCrypto` (`src/services/MeshRelayCrypto.ts`)

Криптография store-and-forward; чистые функции, покрытые тестами.

- Сообщение для получателя вне зоны досягаемости запечатывается на его ключ **кошелька**, а не на сессионный ключ (сессии существуют, только пока запущено приложение получателя).
- Формат: `envelope = version | ephemeralKey(33) | nonce(12) | AES-256-GCM(JSON)`. Ключ = HKDF-SHA256 от x-координаты ECDH (эфемерный ключ × ключ кошелька получателя), salt = SHA-256(ephemeral | ключ получателя).
- Внутри: `{ id, text, timestamp, to, from, sig }`, где `sig` — подпись отправителя EIP-191 по этим полям. Так получатель узнаёт настоящего отправителя, кто бы ни доставил сообщение.
- `openEnvelope` проверяет, что `to` совпадает с собственным адресом, и проверяет подпись; на любую ошибку — одна общая ошибка.
- `routingTag(address)` = 8 байт keccak256("hm-relay:" + адрес в нижнем регистре). Курьеры сопоставляют сообщения по тегу; сам адрес в эфир не передаётся.
- Relay-кадр: `hops(1) | tag(8) | envelope`.
- `MAX_RELAY_HOPS` = 3, `MAX_ENVELOPE_PLAINTEXT` = 3500 байт (более длинные сообщения курьерам не передаются, только напрямую).
- `MeshCrypto.recoverWalletPublicKey(hello)` восстанавливает ключ кошелька из подписанного hello собеседника.

#### `reactions` (`src/store/reactions.ts`)

Чистая логика реакций. Реакции сообщения — объект `{ reactor: emoji }`, где `reactor` — `'me'` или адрес в нижнем регистре. Одна реакция на человека: новая заменяет старую, `null` снимает. Набор эмодзи закрыт (`REACTION_EMOJIS`, проверяется и при отправке, и при приёме), на одно сообщение не больше `MAX_REACTORS` (256) человек. Функции: `withReaction` (иммутабельно), `parseReactions` (проверяет JSON из SQLite и отбрасывает всё некорректное), `serializeReactions` (`null`, если реакций нет), `summarizeReactions` (кружки в порядке меню).

#### `HybridReactionCodec` (`src/services/HybridReactionCodec.ts`)

Тип контента XMTP `hybridmessenger.app/reaction:1.0` = `{ messageId, author?, emoji, action: 'added'|'removed' }`, зарегистрирован в `Client.create({ codecs })`; `shouldPush` = false, fallback — «Реакция 🔥 на сообщение».

- Реакция — отдельный тип контента, а не текст `[REACTION:id:emoji]`: другие XMTP-клиенты не покажут собеседнику непонятный текст, и набранное руками сообщение не превратится в реакцию.
- `decode` проверяет все поля: эмодзи из набора, `author` — адрес, id не длиннее 128.
- **Ссылка на сообщение.** XMTP-id у сторон разные, поэтому реакция указывает пару «автор + id приложения автора». У автора сообщение лежит под этим id, у остальных — под `senderMessageId(author, id)` = `mesh-<author>-<id>`. На сообщения без id приложения (`xmtp-<id>`: файлы, сообщения других XMTP-клиентов) реакция ссылается по XMTP-id без `author`; это срабатывает только там, где сообщение хранится как `xmtp-<id>` (ограничения см. в «Поток данных и тонкие места»).

#### `LocationService` (`src/services/LocationService.ts`)

Отправка геолокации через `react-native-geolocation-service` 5.3.1. Версия закреплена; библиотека старая (последний релиз — 2022 год), но с текущим AGP собирается.

- `getCurrentLocation()` спрашивает разрешение только когда пользователь выбрал «Геолокация». На iOS — `requestAuthorization('whenInUse')`, на Android — `requestMultiple` для FINE и COARSE; достаточно любого из двух, так как с Android 12 пользователь может дать только «приблизительное» местоположение. Затем `getCurrentPosition`: высокая точность, таймаут 15 с, подходят данные не старше 60 с.
- Ошибки — `LocationPermissionError` и `LocationUnavailableError`; их тексты предназначены для пользователя, нативные сообщения об ошибках не показываются.
- **Формат.** Геолокация уходит обычным текстом `[LOCATION:lat:lon]` (`encodeLocation`, 6 знаков после запятой) через обычный `MessengerService.sendMessage`. Поэтому она идёт и **по Bluetooth mesh, и через курьеров**: mesh переносит только текст, а без интернета геолокация нужнее всего.
- `parseLocation` принимает только текст, который целиком состоит из маркера с координатами в допустимых диапазонах. Набранный вручную маркер даст такую же карточку — это безопасно, карточка показывает ровно то, что прислал собеседник.
- `mapsUrl`: на iOS `maps://?ll=…&q=…` (Apple Maps), на Android `geo:lat,lon?q=lat,lon` (Google Maps или выбранное пользователем приложение карт). `openInMaps` при неудаче открывает `https://www.google.com/maps/search/?api=1&query=…` в браузере и никогда не бросает исключений.
- Само приложение ничего не загружает: статичных тайлов карты нет, потому что OpenStreetMap или любой другой тайловый сервер получал бы наш IP и координаты при каждой отрисовке.

#### `HybridTextCodec` (`src/services/HybridTextCodec.ts`)

Тип контента XMTP `hybridmessenger.app/text:1.0` = `{ id, text }`, регистрируется в `Client.create({ codecs })`. Его `fallback` — простой текст, поэтому другие XMTP-приложения тоже показывают сообщение.

#### `messagePreview` (`src/store/messagePreview.ts`)

`previewText(message)` — то, что показывает список чатов: текст, иначе «Фото»/«Видео»/«Голосовое сообщение»/имя файла. Используется и стором, и `DatabaseService`.

#### `MediaService` (`src/services/MediaService.ts`)

Выбор и хранение вложений.

- `pickMedia('photo'|'video'|'file')` использует `react-native-image-picker` (фото масштабируются до 1600 px, качество 0.8) и `@react-native-documents/picker`; при отмене возвращает `null`.
- `persistMedia` копирует файл в `<documentDirectory>/media/` с очищенным именем (`safeFileName`).
- `deleteMedia` удаляет только внутри этой папки.
- Также `readBase64` и `formatFileSize`.
- Доступ к файлам идёт через `expo-file-system/legacy` (API со строковыми URI).

#### `savedMessages` (`src/store/savedMessages.ts`)

`SAVED_CHAT_ID` (`'saved-messages'`) и название чата. Чат Saved Messages распознаётся по этому фиксированному id, а не по колонке в БД.

#### `DatabaseService` (`src/services/DatabaseService.ts`)

Слой хранения поверх `@op-engineering/op-sqlite`.

- Лениво открывает `hybridmessenger.db`, создаёт таблицы в `init()`, добавляет новые колонки в старые базы (`addColumnIfMissing`) и заполняет демо-данные, если таблицы `chats` ещё не было.
- Индексы:
  - `messages.id` — первичный ключ (поиск по id сообщения, `messageExists`, обновление статусов);
  - `messages_chatId_timestamp_idx` — история отдельного чата;
  - `chats_updatedAt_idx` — порядок списка чатов.
- `insertMessage`, `deleteMessage` и `reset` выполняются в транзакции, поэтому ошибка БД не оставляет полузаписанных данных.
- `getMessagesForChatPaginated(chatId, limit, offset)` возвращает одну страницу: `ORDER BY timestamp DESC, rowid DESC LIMIT ? OFFSET ?` (дополнительная сортировка по `rowid` не даёт страницам перекрываться), результат разворачивается, так что страница идёт **от старых к новым**. `offset` считается от самого нового сообщения; некорректные `limit`/`offset` бросают исключение.
- `getMessagesForChat` (вся история) ещё существует, но в приложении больше не вызывается.

**Таблицы mesh-ретрансляции:**

- `relay_queue`: `id` (PK), `kind` (`own`|`carried`), `tag` (routing tag в hex), `recipient` (адрес в нижнем регистре для `own`, иначе NULL), `payload` (JSON `{id,text,timestamp}` для `own`, иначе `''`), `envelope` (base64 или NULL), `hops`, `createdAt` (мс); индекс по `createdAt`.
- `mesh_peers`: `address` (PK, нижний регистр), `publicKey` (сжатый ключ кошелька в hex), `seenAt`.

Методы: `enqueueRelay` (`INSERT OR IGNORE`), `getRelayEntries(notBefore, limit)` (от старых к новым), `setRelayEnvelope`, `deleteRelayEntry`, `purgeRelay(before)`, `countRelay(kind?)`, `savePeerKey`, `getPeerKey`. `reset()` очищает обе таблицы. Строки `own` хранят открытый текст, как и `messages`; строки `carried` — только шифротекст. `deleteMessage` в той же транзакции удаляет из `relay_queue` строку `own-<id>`.

**Реакции:** колонка `messages.reactions` TEXT (JSON, NULL если реакций нет; добавляется через `addColumnIfMissing`). Читается через `parseReactions`, пишется в `insertMessage` и `setMessageReactions(id, reactions)`. `getMessageReactions(id)` возвращает `{ chatId, reactions }` для сообщения, которого нет в памяти.

**Группы:** колонка `chats.groupId` TEXT (NULL для чатов 1:1) и таблица `chat_participants (chatId, walletAddress, PRIMARY KEY (chatId, walletAddress))` — участники, кроме этого кошелька, адреса с контрольной суммой.

- `createChat` записывает группу вместе с участниками в одной транзакции; чат 1:1 по-прежнему один `INSERT`.
- `updateGroupChat(chatId, name, participants)` заменяет название и состав в одной транзакции.
- `getAllChats` читает всех участников одним дополнительным запросом и заполняет `groupId`/`participants` у групповых чатов.
- `reset()` очищает и `chat_participants`.

**Закрепление:** колонка `chats.isPinned` INTEGER 0/1 (`addColumnIfMissing`, по умолчанию 0), `setChatPinned(chatId, pinned)`, читается в `getAllChats`.

**Адресная книга:** таблица `contacts (walletAddress TEXT PRIMARY KEY, nickname TEXT NOT NULL)`. Ключ — адрес в нижнем регистре, чтобы один кошелёк из mesh и из `AddContactScreen` не дал двух записей. `saveContact(address, nickname)` в одной транзакции делает `INSERT OR REPLACE` и обновляет `chats.name` личного чата с этим адресом (`lower(peerAddress)`, `groupId IS NULL`). `getContacts()` возвращает `{ адрес: ник }`. `reset()` очищает таблицу: ники принадлежат прежней личности.

#### `EnsService` (`src/services/EnsService.ts`)

Имя `.eth` → адрес кошелька через `ethers` (`JsonRpcProvider.resolveName`), без API-ключей.

- `isEnsName(input)` проверяет окончание `.eth`. `resolveEnsName(input)` нормализует имя (`ensNormalize`, ENSIP-15: отклоняет некорректные имена и омоглифы), без сети сразу бросает ошибку и возвращает `{ name, address }` с контрольной суммой.
- Узлы (`ENS_RPC_URLS`) опрашиваются **по очереди**: `eth.llamarpc.com`, `ethereum-rpc.publicnode.com`, `eth.drpc.org`. Следующий узел спрашивается только при сбое предыдущего, поэтому имя не уходит лишним хостам. Несколько узлов нужны потому, что `eth.llamarpc.com` при проверке отвечал HTTP 525. `cloudflare-eth.com` не подошёл: на вызове ENS он отдаёт `missing revert data`.
- На узел — таймаут запроса 6 с и общий 8 с. Провайдер создаётся на вызов (`staticNetwork` без `eth_chainId` и опроса сети, `batchMaxCount: 1`) и уничтожается в `finally`.
- **Несуществующее имя.** `ethers` 6.17 сообщает о нём исключением `CALL_EXCEPTION` с `revert.name === 'ResolverNotFound'`, а не `null`; `null` приходит при имени без адреса. Оба случая окончательны. Сбой узла бывает тем же `CALL_EXCEPTION`, но без `revert`, и ведёт к следующему узлу.
- **`disableCcipRead = true`:** иначе резолвер, который выбирает владелец имени, мог бы заставить телефон обратиться на любой URL. Поэтому имена с внецепочечным резолвером (например, `jesse.base.eth`) не находятся.
- Ошибки — `EnsResolveError`, их текст предназначен для пользователя. Искомое имя не пишется в логи: оно показывает, с кем человек общается.

#### `NetworkService` (`src/services/NetworkService.ts`)

Единственное место, которое обращается к NetInfo. При импорте вызывает `NetInfo.configure`; экспортирует `isOnlineState`, `isOnline()`, `subscribeToOnline(listener)` (булевы значения) и хук `useIsOnline()`.

#### `AccountService` (`src/services/AccountService.ts`)

`getWalletAddress()`, `getSeedPhrase()` и `signOut()`. `signOut` выполняет по порядку: `stopServices`, `resetXMTP`, `clearXMTPKey`, `deleteWallet`, `DatabaseService.reset`, `clearAllMedia`; затем очищает стор, заново выполняет hydrate и вызывает `startServices()`, который при первом обращении создаёт новую личность. Каждый шаг выполняется, даже если предыдущий упал; в этом случае в конце бросается общая ошибка без подробностей.

#### `WalletService` (`src/services/WalletService.ts`)

Ethereum-личность устройства.

- `loadWallet()` возвращает сохранённый `ethers` `Wallet` или создаёт его при первом запуске. **После первой загрузки кошелёк кешируется в памяти**: `HDNodeWallet.fromPhrase` — это PBKDF2-SHA512 × 2048 на JS, десятки–сотни мс на вызов, а mesh вызывает `loadWallet` на каждый relay-кадр. `deleteWallet()` сбрасывает кеш; тесты, имитирующие «следующий запуск» в одном процессе, должны сначала вызвать `deleteWallet()`.
- `createNewWallet()` отказывается перезаписывать существующий ключ.
- Новые кошельки создаются через `HDNodeWallet.createRandom()`; в запись keychain сохраняется **фраза из 12 слов** (ключ выводится из неё).
- Кошельки, созданные раньше, хранят в той же записи голый приватный ключ `0x…` и продолжают работать, но фразы у них нет: `getSeedPhrase()` возвращает для них `null` (экран профиля об этом сообщает).
- `deleteWallet()` очищает запись.
- Экрана импорта / восстановления по фразе пока нет.

#### `XMTPService` (`src/services/XMTPService.ts`)

**Сессия и отправка текста.**

- `initializeXMTP()` строит EOA-подписанта из кошелька и вызывает `Client.create()`. Сессия кешируется, так что клиент и XMTP-инсталляция всегда одни.
- `sendMessage(client, address, text)` проверяет `canMessage`, затем вызывает `findOrCreateDmWithIdentity`.
- Кодеки: `HybridTextCodec`, `IPFSFileCodec`, `HybridReactionCodec`.
- `XMTP_ENV` = `__DEV__ ? 'dev' : 'production'`: debug-сборки работают в тестовой сети XMTP, release — в рабочей, поэтому выпущенное приложение не может оказаться в `dev`. Контакты и личности между сетями не переносятся.

**Группы** (встроенные MLS-группы XMTP):

- `createGroupConversation(client, addresses, name)`:
  - очищает название (`cleanGroupName`: управляющие и bidi-символы убираются — bidi-override мог бы выдать одно название за другое; пробелы схлопываются; не длиннее `MAX_GROUP_NAME` = 64);
  - убирает повторы и собственный кошелёк, допускает не больше `MAX_GROUP_MEMBERS` (50) участников;
  - вызывает `canMessage` для всех и, если кого-то нет в XMTP, бросает `GroupMembersUnreachableError` (с полем `addresses`) — до создания чего-либо;
  - затем `newGroupWithIdentities(identities, { name, permissionLevel: 'admin_only' })`: добавлять и удалять участников и переименовывать группу может только создатель. С `all_members` любой участник мог бы привести в группу кого угодно, а интерфейса, чтобы это заметить, нет;
  - возвращает `GroupInfo` `{ groupId, name, members }` (members — остальные участники, адреса с контрольной суммой).
- `getGroupInfo(client, groupId)` читает название и участников (участники без Ethereum-идентификатора пропускаются, сохраняется не больше 250).
- id группы проверяется по формату (`[0-9a-zA-Z_-]{1,128}`) и ищется через `findGroup`; если группы нет, один раз выполняется `conversations.sync()`.
- `XMTPTarget` = `{ kind: 'dm', address } | { kind: 'group', groupId }`. `sendGroupMessage(client, groupId, text, messageId?)` — HybridText, как в DM; `sendGroupMediaMessage(client, groupId, media)` — те же правила встраивания/IPFS, что у `sendMediaMessage` (оба идут через `sendMediaTo`); `sendReaction(client, target, reaction)`.

**Приём.** `listenForMessages(client, onMessageReceived, sinceMs)`:

- стримит **личные чаты и группы** (`client.conversations.streamAllMessages(…, 'all', …)`);
- превращает каждое в `IncomingXMTPMessage` (`toIncomingMessage`: текст из `nativeContent.text`, встроенный `attachment` или `remoteAttachment`, который отмечается только именем файла; наша реакция `reaction`; `groupUpdate: true` для контента `groupUpdated` группы — изменились название или состав, либо нас добавили; вне группы такое сообщение отбрасывается; собственные сообщения, реакции в формате самого XMTP, квитанции и неизвестные отправители пропускаются; адрес отправителя берётся из `Client.inboxStatesForInboxIds` и кешируется по inbox);
- проставляет `groupId`, если топик сообщения принадлежит группе (`findConversationByTopic`, кешируется по топику). Если топика нет в локальной базе XMTP, выполняется один `conversations.sync()`; если беседа так и не нашлась, сообщение **пропускается (бросается исключение) и никогда не считается личным** — иначе оно легло бы в чат 1:1 с отправителем, и проверка дубликатов потом не пустила бы его в группу. Сообщения без топика считаются личными;
- переоткрывает стрим через 5 с после закрытия (и продолжает пытаться каждые 5 с, если переоткрытие не удалось);
- перед этим догоняет пропущенное (`syncAllConversations`, затем до 50 сообщений на каждый DM **и каждую группу** (`listGroups`) после `sinceMs`, от старых к новым);
- возвращает функцию остановки.

`resetXMTP()` отменяет стрим, удаляет локальную базу XMTP и забывает сессию; `clearXMTPKey()` удаляет ключ БД.

**Файлы.** `sendMediaMessage(client, address, media, upload?)`:

- до `MAX_INLINE_ATTACHMENT_BYTES` (700 КБ; сообщение XMTP — около 1 МБ, а base64 добавляет треть) файл уходит встроенным контентом `attachment`;
- больше, до `IPFSService.MAX_IPFS_FILE_BYTES` (10 МБ), — **через IPFS** (см. `IPFSService`): сначала `findDm` (проверка `canMessage`), чтобы ничего не загружать для недостижимого собеседника, затем `uploadEncryptedFile`, затем `dm.send({cid,key,name,mime,size}, { contentType: IPFS_FILE_TYPE })`;
- только если вызывающий код передал `upload`, большой файл уходит на этот хост как XMTP `remoteAttachment` (в приложении так никто не делает).

**Восстановление истории.** `syncHistory(client, onMessage, maxPerConversation = 2000)` нужен для восстановления истории кошелька, восстановленного по seed-фразе:

- выполняет `syncAllConversations`, затем читает каждый DM от новых к старым страницами по `HISTORY_PAGE_SIZE` (100, `direction: 'DESCENDING'`, `beforeNs` = самое старое сообщение предыдущей страницы) до лимита на диалог;
- останавливается на `HISTORY_MAX_TOTAL` (10 000) сообщений в сумме (всё держится в памяти для сортировки);
- передаёт сообщения в `onMessage` **от старых к новым по всем DM сразу**, по одному (если обработчик бросает исключение, пропускается только это сообщение);
- включает оба направления: собеседник определяется один раз на DM (`dm.peerInboxId()` → `resolveAddress`; DM без Ethereum-идентификатора пропускаются) и становится `from` для всех сообщений этого DM; сообщения, отправленные этим inbox, помечаются `own: true` (для них `from` — собеседник чата, а не отправитель);
- разбор тела сообщения общий с `toIncomingMessage` (`readBody`);
- в XMTP есть только то, что ещё хранят сеть или другие инсталляции аккаунта;
- читаются только DM: история групп не восстанавливается.

#### `MessengerService` (`src/MessengerService.ts`)

Оркестратор транспорта.

##### Отправка текста: `sendMessage(chatId, text)`

1. **Оптимистичный UI.** Сообщение сразу добавляется в стор со статусом `pending` (`addMessage(…, { optimistic: true })`, пузырь появляется мгновенно), затем сохраняется в SQLite. Если сохранение не удалось, пузырь удаляется, вызов отклоняется и ничего не отправляется. В сеть сообщение уходит только после сохранения. То же относится к `sendMediaMessage` и Saved Messages.
2. Проверка подключения через NetInfo.
3. Онлайн — отправка через XMTP на `peerAddress` чата. Офлайн — лог «Нет интернета, переключаюсь на Mesh» и отправка через `MeshService`.
4. **Переход XMTP → Mesh.** Если онлайн-отправка через XMTP не удалась (исключение, XMTP не стартовал или не уложился в `XMTP_SEND_TIMEOUT_MS` = 10 с; таймаут лишь прекращает ожидание и не отменяет сам вызов) и у чата есть `peerAddress`, пишется лог «XMTP недоступен, переключаюсь на Mesh» и вызывается `MeshService.sendMessage`.
   - Находится ли собеседник рядом, решает сам `MeshService` (его 15-секундное сканирование должно найти устройство, чей подписанный hello доказывает владение адресом), отдельной проверки нет.
   - Если собеседник не найден, сообщение ставится в relay-очередь и `MeshService.sendMessage` возвращает `'queued'` вместо исключения (см. `MeshService`). Исключение по-прежнему бросается при выключенном Bluetooth или отсутствии разрешений.
   - Чат без адреса пропускает этот шаг.
   - Если XMTP-отправка после таймаута всё же пройдёт, собеседник отбросит вторую копию по id сообщения (см. «Дубликаты»).
   - Переход и таймаут есть только у `sendMessage` (текст); `flushPendingMessages` и `sendMediaMessage` используют только XMTP (файлы по mesh не передаются).
5. Итоговый статус записывается в стор и БД:
   - `sent` — XMTP;
   - `mesh` — передано в Bluetooth (как офлайн-путь или как запасной вариант), **доставлено или поставлено в очередь на ретрансляцию** — без различия; квитанции о доставке нет, очередь повторов позже отправит сообщение через XMTP;
   - `failed` — не удалось ни через XMTP, ни через mesh (если он пробовался).

##### Приём через mesh

`startMesh()` (вызывается из `startServices`) запускает `MeshService` и сохраняет входящие mesh-сообщения через `receiveMeshMessage`. Эта функция обрабатывает сообщения по одному: находит или создаёт чат по проверенному адресу отправителя, присваивает id с пространством имён `mesh-<sender>-<id>`, отбрасывает дубликаты и слишком большие данные, а в `timestamp` записывает локальное время.

##### Отправка файлов: `sendMediaMessage(chatId, picked)`

- Сначала выполняются проверки; при нарушении бросается `MediaSendError` (текст для пользователя, ничего не сохраняется и не копируется):
  - офлайн и файл больше `MAX_MESH_MEDIA_BYTES` (100 КБ) — сообщение `MESH_MEDIA_TOO_LARGE`: «Файл слишком большой для передачи по Bluetooth. Подключитесь к интернету или Wi-Fi Direct»;
  - онлайн и файл больше `IPFSService.MAX_IPFS_FILE_BYTES` (10 МБ) — «Файл слишком большой для отправки (максимум 10 МБ).».
- Файлы от 700 КБ до 10 МБ идут через IPFS (маршрут выбирает `XMTPService.sendMediaMessage`).
- Затем файл копируется через `persistMedia`, сохраняется сообщение `pending` с полями вложения (если сохранение не удалось, копия удаляется) и отправляется через XMTP.
- **Mesh пока не умеет передавать файлы:** офлайн-файл размером до 100 КБ сохраняется и получает статус `failed` с предупреждением.
- Файлы в Saved Messages сохраняются как `sent` без проверки размера и без транспорта.

##### Жизненный цикл: `startServices()` / `stopServices()`

`startServices()` вызывается один раз из `App.tsx`:

- запускает Bluetooth (`startMesh`), запрашивает разрешение на уведомления (`initNotifications`, только на переднем плане), подписывается на состояние сети и на `AppState`;
- всякий раз, когда телефон онлайн **и приложение на переднем плане**, выполняет `startReceivingXMTP()` (инициализирует XMTP и вызывает `listenForMessages`, догоняя пропущенное начиная с самого нового уже сохранённого входящего сообщения со статусом `sent`), затем `syncHistoryIfNeeded()`, затем `flushPendingMessages()`;
- при переходе в офлайн или в `background` останавливает стрим; в фоне также вызывает `MeshService.stop()` (Bluetooth перестаёт вещать и не расходует батарею);
- при возврате на передний план заново запускает Bluetooth и стрим, догоняющая синхронизация воспроизводит пропущенное;
- состояние iOS `inactive` считается передним планом;
- NetInfo сразу вызывает слушателя один раз, это покрывает старт приложения.

`stopServices()` отменяет всё перечисленное, включая подписку на `AppState`.

Если стрим не стартовал, а он по-прежнему нужен (онлайн, передний план, epoch не изменился), `scheduleXMTPRetry` повторно вызывает `applyConnectivity()` через `XMTP_RETRY_MS` (15 с). Поэтому кратковременный сбой XMTP при старте больше не оставляет приложение «глухим» до следующей смены состояния сети. `stopReceivingXMTP()` отменяет повтор.

Обработанные гонки:

- `stopReceivingXMTP()` увеличивает `xmtpStreamEpoch`, поэтому `startReceivingXMTP()`, который ещё запускался, когда пропала сеть (или приложение ушло в фон), закрывает свой стрим, а не оставляет его открытым;
- вызов `flushPendingMessages()` во время уже идущей отправки очереди заставляет её выполниться ещё раз после завершения (очередь была собрана раньше);
- финальная запись статуса отправки (`settleStatus`) при ошибке БД пишет лог, а не отклоняет промис: сообщение уже ушло, а иначе `ChatScreen` вернул бы текст в поле ввода и спровоцировал бы дубликат.

##### Приём через XMTP: `receiveXMTPMessage(incoming, { history? })`

Сообщение XMTP сохраняется так же, как mesh-сообщение:

- чат ищется по адресу отправителя (без учёта регистра) или создаётся;
- id имеют вид `xmtp-<xmtp id>` (дубликаты отбрасываются, поэтому догоняющая синхронизация безопасна), статус `sent`, `timestamp` — время отправителя, но не позже текущего; текст обрезается до 16384 символов;
- встроенное вложение сохраняется через `saveBase64` (очищенное имя; MIME-тип должен иметь вид `type/subtype`, не длиннее 64+64 символов, иначе становится `application/octet-stream`; больше ~700 КБ — отклоняется и заменяется текстовой пометкой; если затем падает запись в БД, сохранённый файл удаляется);
- удалённое вложение (remote attachment) **никогда не скачивается** (это был бы запрос к хосту вне XMTP) и показывается текстовой пометкой.

Приём через mesh и XMTP идёт через одну очередь (`enqueueReceive`), поэтому два первых сообщения от нового отправителя не создадут два чата. Очередь вынесена в `src/receiveQueue.ts`, чтобы `MessengerGroups` и `MessengerReactions` пользовались ею без циклических импортов; `senderMessageId`, `xmtpMessageId` и `OWN_SENDER_ID` лежат в `src/messageIds.ts` (`MessengerService` по-прежнему реэкспортирует `senderMessageId`).

**Группы и реакции при приёме:**

- `groupUpdate` только вызывает `ensureGroupChat(groupId, { refresh: true })`, сообщение не сохраняется;
- `reaction` передаётся в `receiveReaction` вместе с чатом, откуда пришла: группа по `groupId` или чат 1:1 с отправителем. **Реакция никогда не создаёт чат**, не даёт уведомления и не увеличивает счётчик непрочитанных;
- сообщение с `groupId` сохраняется в чат группы: каждое групповое сообщение проходит через `ensureGroupChat`, который при первом сообщении создаёт чат по данным `getGroupInfo` («Группа», если названия нет). `senderId` — отправитель;
- поиск чата 1:1 (`findDirectChat`) никогда не находит групповой чат.

**Отправка в группы.** `sendMessage`, `sendMediaMessage` и `flushPendingMessages` выбирают `XMTPTarget` для чата (`xmtpTargetOf`: сначала `groupId`, иначе `peerAddress`). Сообщение в группу идёт **только через XMTP**, без mesh и без запасного пути: mesh работает 1:1, а рассылка по Bluetooth показала бы всем телефонам вокруг, кто состоит в группе. Без интернета сообщение получает `failed` и уходит при следующем проходе очереди повторов. `forgetQueuedMessage` вызывается только для отправок 1:1.

`MessengerService.ts` занимает около 980 строк — больше рекомендуемых 800. Логика групп и реакций вынесена в отдельные модули, чтобы файл не рос дальше; разделение остального (приём / отправка) — отдельный рефакторинг.

С флагом `history`:

- уведомление не показывается, сообщение добавляется через `addMessage(…, { countUnread: false })`;
- сообщение истории с `own: true` сохраняется с `senderId: 'me'` под своим исходным `senderMessageId` (id, который дало ему это приложение, — так он совпадёт с локальной копией) или под `xmtp-<id>`, в чате `incoming.from` (собеседника). Вне истории `own` игнорируется;
- `ipfsFile` из истории **не скачивается** (текстовая пометка «… из истории не загружено»).

Живой `ipfsFile` скачивается через `IPFSService.downloadDecryptedFile({cid,key}, size)` (заявленный размер больше 10 МБ → не скачивается, текстовая пометка), сохраняется через `saveBase64`, MIME проходит через `safeMime`. Если скачивание или расшифровка не удались, остаётся пометка «Вложение «…» не удалось загрузить из IPFS». Загрузки выполняются внутри очереди приёма, по одной.

Оба пути приёма после сохранения сообщения вызывают `notifyNewMessage(chat.id, chat.name)` (не для дубликатов и не для истории), **не дожидаясь результата**, чтобы зависший запрос разрешения не останавливал очередь приёма.

##### Синхронизация истории: `syncHistoryIfNeeded()`

Вызов общий для параллельных обращений. Загружает историю XMTP кошелька один раз на кошелёк и устройство:

- если `isHistorySynced(address)` — ничего не делает;
- если у устройства **нет собственной истории** (нет сообщений с `senderId: 'me'` или с id, начинающимся на `mesh-`/`xmtp-`; демо-чаты не считаются), запускает `XMTPService.syncHistory` и сохраняет каждое сообщение через очередь приёма как `receiveXMTPMessage(m, { history: true })`;
- в обоих случаях затем вызывает `markHistorySynced`.

Устройство, у которого уже есть свои сообщения, только помечается: отправленные с него файлы не несут id приложения и вернулись бы копиями. Неудачная синхронизация не помечается и повторяется при следующем подключении. На практике это срабатывает на свежей установке и — когда появится такой экран — после восстановления кошелька (экрана импорта по фразе пока нет).

##### Очередь повторов: `flushPendingMessages()`

Повторно отправляет через XMTP собственные сообщения со статусом `failed` или `mesh`: от старых к новым, одна отправка очереди за раз, только онлайн; при потере связи останавливается.

- Пропускает: Saved Messages, чаты без `peerAddress`, пустой текст и файлы больше лимита IPFS (10 МБ).
- Текст, ушедший со статусом `sent`, удаляется и из Bluetooth relay-очереди (`MeshService.forgetQueuedMessage`, по возможности).
- Статус записывается только с результатом (промежуточного `pending` нет), поэтому прерванная отправка просто повторяется.
- Сообщение `mesh`, которое уже дошло до собеседника по Bluetooth, отправляется снова, но собеседник отбрасывает копию (см. «Дубликаты» в разделе «Поток данных и тонкие места»).

#### `TrafficService` (`src/services/TrafficService.ts`)

Счётчики трафика за сессию: zustand-стор `useTraffic` (`sentBytes`, `receivedBytes`), `recordSent`, `recordReceived`, `resetTraffic`, `utf8Bytes`.

- **NetInfo объёмов не знает**: он сообщает только тип сети и скорость канала (`rxLinkSpeed`/`txLinkSpeed`). Настоящие счётчики на Android есть в `TrafficStats`, но для них нужен свой нативный модуль, а на iOS аналога для приложения нет. Поэтому `MessengerService` считает сам: успешно отправленный через XMTP текст (`sendViaXMTP`), файл (`sendMediaViaXMTP`, с повторами очереди) и сохранённое входящее (`receiveXMTPMessage`, дубликаты не считаются).
- Это оценка снизу: служебные данные XMTP, шифрование и реакции не входят. Bluetooth не считается.
- Значения только в памяти, новый запуск начинает с нуля.

#### `RetentionService` (`src/services/RetentionService.ts`)

Автоудаление сообщений и файлов.

- Срок для сообщений — `RetentionDays` = `7 | 30 | null` («Никогда»), хранится в AsyncStorage под ключом `privacy:retentionDays` (не секрет, как и тема). `loadRetentionDays()` (некорректное значение или ошибка чтения = «Никогда»), `saveRetentionDays(days)` (неизвестный срок — исключение; `null` удаляет ключ), `getRetentionDays()`. Текущее значение держится в памяти, потому что `retentionCutoff(now)` вызывается на каждое входящее сообщение: граница в мс, `0` при «Никогда».
- `runRetentionCleanup(now)` читает настройку и вызывает `DatabaseService.deleteMessagesOlderThan(cutoff)`, затем удаляет файлы вложений удалённых сообщений (`deleteMedia`; ошибки по файлам игнорируются: лишний файл безвреден, сообщение без файла — нет). Возвращает число удалённых сообщений, ошибки базы пробрасывает.
- **Срок для медиа** — отдельная настройка `privacy:mediaRetentionDays` с теми же значениями: файлы занимают место, а текст почти нет. `loadMediaRetentionDays`, `saveMediaRetentionDays`, `mediaRetentionCutoff(now)`. `runMediaRetentionCleanup(now)` удаляет только файлы старше срока и возвращает id затронутых сообщений; `clearMediaCache()` (кнопка в настройках) делает то же без срока. Обе идут через `DatabaseService.detachMediaOlderThan`: сначала база, потом файлы, поэтому сбой оставит лишний файл, а не ссылку на пустоту.
- **Что остаётся при удалении файла:** сообщение, его текст, тип, имя и размер вложения. Стирается только `mediaUrl`, чат показывает «Файл удален». Сообщение остаётся в базе под своим id, поэтому догон XMTP считает его дубликатом и файл не вернётся. Неотправленные сообщения (`pending`/`failed`/`mesh`) пропускаются: очередь повторов читает файл с диска. `canRetry` дополнительно не повторяет сообщение без файла, иначе ушла бы одна подпись.
- **Saved Messages исключён из всех правил:** автоудаления сообщений, автоудаления медиа и кнопки очистки кэша. Условие `chatId != SAVED_CHAT_ID` стоит прямо в SQL `deleteMessagesOlderThan` и `detachMediaOlderThan`.
- **Когда запускается:** в `useChatStore.hydrate()` сразу после `DatabaseService.init()` — то есть при каждом старте приложения, до загрузки сообщений в память, — и из `SettingsScreen` при выборе срока. Ошибка очистки в `hydrate` только пишется в лог и не мешает открыть приложение. Фонового таймера нет: в фоне приложение не работает.
- **Что удаляется:** все сообщения старше срока (кроме Saved Messages), их вложения и свои сообщения, ждущие курьера по Bluetooth (`own-<id>` в `relay_queue`). Чаты остаются, у них обновляется превью.
- **Чтобы удалённое не вернулось:** `receiveXMTPMessage` не сохраняет сообщения с `sentAt` старше `retentionCutoff()` (это закрывает и догон XMTP, и синхронизацию истории), а догон после перерыва начинается не раньше этой границы (`newestXMTPTimestamp`).
- Удаление только локальное: у собеседников и в сети XMTP сообщения остаются, как и при ручном удалении.

`runMediaRetentionCleanup` запускается в `hydrate` там же, в отдельном `try`: сбой очистки сообщений не оставляет файлы на диске. Очистка кэша запускается только по кнопке.

`DatabaseService.detachMediaOlderThan(cutoff)` — в одной транзакции находит подходящие вложения и стирает им `mediaUrl`; возвращает `{ ids, mediaUrls }`. `DatabaseService.getStorageUsage()` суммирует `mediaSize` по типам (без обхода папки; файл без записи в базе, оставшийся после сбоя, не считается) и берёт размер базы из `PRAGMA` (путь к файлу на платформах разный; WAL-журнал и база XMTP не входят).

`DatabaseService.deleteMessagesOlderThan(cutoff)` выполняет всё в одной транзакции: находит затронутые чаты и пути вложений, удаляет записи `own-<id>` из `relay_queue`, удаляет сообщения с `timestamp < cutoff` и пересчитывает `lastMessage` каждого затронутого чата (через `previewText` нового последнего сообщения или `''`). Возвращает `{ deleted, mediaUrls }`; граница ≤ 0 или не число — исключение. Запрос идёт полным проходом по `messages`: индекс `(chatId, timestamp)` начинается с `chatId`, а отдельный индекс по `timestamp` замедлял бы каждую запись ради одного прохода при старте.

#### `ExportService` (`src/services/ExportService.ts`)

Экспорт истории в JSON, полностью на телефоне (`react-native-fs` 2.20.0 и `react-native-share` 12.3.1, версии закреплены).

- `buildHistoryExport(now)` читает из SQLite все чаты (`getAllChats`) и всю историю каждого (`getMessagesForChat`, по одному чату) и собирает объект `{ format: 'hybrid-messenger-export', version: 1, exportedAt, chats: [{ ...чат, messages }] }`. В файл **не попадают**: ключи, seed-фраза и ключ базы XMTP (они только в keychain, экспорт к нему не обращается), пути к вложениям (`mediaUrl`) и сами файлы вложений (остаются имя, тип и размер), `chatId` у сообщений, счётчики непрочитанных, очередь ретрансляции и ключи mesh-собеседников. Вся история собирается в памяти — для десятков тысяч сообщений это несколько мегабайт.
- `exportHistory()` пишет JSON в `RNFS.CachesDirectoryPath/hybrid-messenger-export.json` и открывает системное меню «Поделиться» (`Share.open`, `type: 'application/json'`, `failOnCancel: false` — отмена не ошибка). Куда отправить файл, решает пользователь; само приложение файл никуда не отправляет. На Android `react-native-share` отдаёт файл через собственный FileProvider (`${applicationId}.rnshare.fileprovider`, путь `cache-path`), правки манифеста не нужны.
- **Файл не зашифрован** — экран предупреждает об этом.
- **Когда удаляется файл:** не сразу после закрытия меню — на Android меню закрывается, как только выбран получатель, а он (почта, мессенджер) может прочитать файл позже, и удаление дало бы пустое вложение. Копия живёт до следующего экспорта (перезаписывается) или до следующего запуска приложения: `startServices()` вызывает `removeExportFile()`. Кэш недоступен другим приложениям.

#### `chatOrder` (`src/store/chatOrder.ts`)

`sortChats(chats)` — порядок списка: Saved Messages, закреплённые, остальные, а внутри каждой группы новые сверху по `Chat.lastMessageAt`. Положение выводится только из данных чата, поэтому откреплённый чат сам возвращается на своё место. Вызывается в `hydrate`, `setChatPinned`, `createChat`, `createGroupChat` и `addMessage` (в том числе при откате неудачной записи), так что `store.chats` отсортирован всегда, а чат поднимается вверх при новом сообщении. Всё, что вставляет чат в `chats` или меняет его время, обязано пройти через него.

`lastMessageAt` в SQLite — это колонка `chats.updatedAt` (отдельная колонка дублировала бы её): время последнего сообщения, а у чата без сообщений — время создания. Правило одно (`timeAfterMessage` в сторе, тот же `CASE` в `insertMessage`): первое сообщение задаёт время напрямую, иначе чаты из восстановленной истории получили бы момент восстановления; дальше время только растёт, и сообщение с более ранним временем отправителя не опускает чат. Удаление сообщения (вручную и автоудалением) время не меняет, чат остаётся на месте.

#### `MessengerGroups` (`src/MessengerGroups.ts`)

- `createGroup(name, addresses)` (вызывается из `CreateGroupScreen`): проверяет название, участников (от 1 до 50) и наличие интернета, вызывает `createGroupConversation`, затем сохраняет чат **через очередь приёма** — сообщение из новой группы может прийти одновременно и не должно создать второй чат; если чат с этим `groupId` уже есть, используется он.
- Ошибки — `GroupCreateError` с текстами для пользователя: недоступные контакты перечисляются короткими адресами, любая другая ошибка — общей фразой (причина пишется в лог). Если группа создана в XMTP, но локально не сохранилась, пользователь видит, что она появится с первым сообщением.
- `ensureGroupChat(groupId, { refresh? })` (вызывать внутри очереди приёма): создаёт чат по данным сети или, с `refresh`, обновляет название и состав, если они изменились. **Если `getGroupInfo` упал** (группа ещё не синхронизирована, кратковременный сбой сети), чат всё равно создаётся — «Группа» без участников, — и сообщение сохраняется: догон начинается после самого нового входящего сообщения и потерянное сюда уже не вернул бы. Групповой чат без участников перечитывается при следующем сообщении.

#### `MessengerReactions` (`src/MessengerReactions.ts`)

- `reactToMessage(chatId, messageId, emoji)` (вызывается из `ChatScreen`) переключает вашу реакцию: тот же эмодзи ещё раз — снять.
- Ваши нажатия выполняются по очереди (очередь на уровне модуля), поэтому решение «поставить / снять» принимается после сохранения предыдущего нажатия: быстрое двойное нажатие — это «поставить + снять», а не две постановки.
- Реакция сначала применяется локально (`store.applyReaction`: SQLite, затем память). Если у чата есть адресат, это не Saved Messages и есть интернет, по XMTP уходит `HybridReaction`. Ссылка строится в `reactionReference(message, ownAddress)`: своё сообщение → `{messageId: id, author: own}`; `mesh-<addr>-<id>` → `{messageId: id, author: addr}`; `xmtp-<id>` → `{messageId: id}`; демо-сообщения → ничего.
- Если отправка не удалась или нет сети, реакция остаётся только у вас: очереди повторов нет, по Bluetooth реакции не передаются.
- `receiveReaction(chat, incoming, ownAddress, own)` переводит ссылку в локальный id (автор — этот кошелёк → исходный id; другой автор → `senderMessageId`; без автора → `xmtp-<id>`) и применяет реакцию `incoming.from` (`'me'` для собственной истории).

#### `MeshService` (`src/services/MeshService.ts`)

Офлайн-транспорт через Bluetooth. Каждый телефон выполняет обе роли.

**Peripheral** (`react-native-multi-ble-peripheral`):

- рекламирует (advertising) `SERVICE_UUID` без имени устройства;
- вызовы `start()`, сделанные во время уже идущего запуска, разделяют его, а `stop()` отменяет запуск в процессе (счётчик `epoch`), поэтому быстрое переключение фон/передний план не оставляет два peripheral или рекламу после остановки;
- отдаёт 99-байтовый сессионный hello, разбитый на пять характеристик `HELLO_UUIDS` не более 20 байт каждая, и принимает разбитые на части кадры на `INBOX_UUID`.

**Central** (`react-native-ble-plx`): `sendMessage(address, message)` сканирует эфир (таймаут 15 с), по очереди подключается к каждому устройству и читает его hello. Запись выполняется только на устройство, чей подписанный hello доказывает владение `address`.

Сервис работает только на переднем плане (фоновых режимов нет): `MessengerService` останавливает его при уходе приложения в фон.

**Переключатель Bluetooth.** `start()` запоминает обработчик (`wantedHandler`) и один раз подписывается на `BleManager.onStateChange`:

- `PoweredOff` разбирает peripheral (`teardown()`; раньше `peripheral` оставался установленным, `start()` считал мёртвое радио работающим, и телефон оставался невидимым до перезапуска);
- `PoweredOn` запускает его снова, если он по-прежнему нужен;
- публичный `stop()` забывает обработчик и отписывается; неудачный запуск только выполняет `teardown` (обработчик сохраняется, поэтому последующее включение Bluetooth всё равно поднимет mesh);
- отправка текста, прерванная выключением Bluetooth, отклоняется (`failed`) и позже уходит через XMTP; недособранный кадр у получателя истекает в реассемблере (30 с).

Файлы никогда не передаются по Bluetooth. Сканирование идёт во время отправки (заканчивается через 15 с) и во время relay-обхода (см. ниже). `ensurePermissions()` запрашивает runtime-разрешения Android.

##### Store-and-forward (`relay_queue`)

`sendMessage` возвращает `'delivered' | 'queued'`.

- Если сканирование закончилось, а получатель не найден (`RecipientNotNearbyError`), сообщение помещается в `relay_queue` строкой `own` (`id` = `own-<messageId>`). Если ключ кошелька получателя известен по прежней встрече (`mesh_peers`, сохраняется при каждом `probe` через `recoverWalletPublicKey`), сообщение один раз запечатывается `sealEnvelope` и конверт сохраняется, так что каждый курьер получает одни и те же байты.
- Третья характеристика, `RELAY_UUID` (write-without-response, разбиение на части как у INBOX), передаёт relay-кадры.
- При каждом подключении к другому телефону (каждое устройство, опрошенное в поисках получателя отправки; получатель после прямой записи; каждый телефон, найденный обходом) выполняется `exchangeWithPeer`:
  - записи, чей routing tag совпадает с адресом собеседника, **доставляются и удаляются** (строки `own` — обычным INBOX-кадром с сессионным шифрованием, строки `carried` — сохранённым конвертом через RELAY);
  - все остальные записи **сохраняются** и передаются собеседнику как запечатанный конверт с `hops + 1` — только если запечатаны, `hops < MAX_RELAY_HOPS`, не больше 20 за подключение и не одному и тому же кошельку дважды за сессию приложения.
- На стороне получателя relay-кадры обрабатываются по одному (`receiveRelayFrameInOrder`):
  - кадр с нашим тегом открывается ключом кошелька (`openEnvelope`, подпись проверяется); его подписанный `timestamp` должен быть не старше `(MAX_RELAY_HOPS + 1) × RELAY_TTL_MS` и не дальше 10 мин в будущем (это ограничивает повторы курьерами); затем он идёт в `onMessage`, как прямое сообщение (так что `receiveMeshMessage` дедуплицирует его по id);
  - иначе конверт сохраняется строкой `carried` (`carried-<envelopeId>`; не больше `MAX_CARRIED_ENTRIES` = 200; кадры с `hops > 3` отбрасываются).
- Записи истекают через `RELAY_TTL_MS` (48 ч, считается на каждом телефоне от момента получения).
- `relaySweep()` выполняется между отправками в той же очереди и ничего не делает при пустой очереди: сканирует 8 с и обменивается с каждым найденным телефоном. После `start()` запускается каждые `RELAY_SWEEP_INTERVAL_MS` (5 мин), пока приложение на переднем плане; `stop()` его отменяет.
- `forgetQueuedMessage(messageId)` удаляет строку `own` (вызывается после того, как сообщение ушло через XMTP).

Ограничения:

- курьеру для приёма и передачи нужно открытое приложение на переднем плане;
- сообщение при первом контакте (ключ кошелька ещё не встречался) ждёт только прямой встречи;
- тексты, чей запечатанный payload больше 3500 байт, курьерам не передаются;
- слоты для чужих конвертов (200) выдаются в порядке поступления, поэтому враждебный телефон рядом может забить их мусором на 48 ч (квоты на отправителя пока нет);
- сообщение в очереди показывается как `mesh` (одна точка), хотя его ещё никто не получил;
- курьер, сохранивший конверт, может повторно доставить сообщение, которое получатель удалил, в пределах описанного временного окна (tombstone-записей нет).

#### `MeshCrypto` (`src/services/MeshCrypto.ts`)

Чистая, тестируемая криптография для mesh.

- `createSession` создаёт эфемерный ключ secp256k1 на сессию приложения и подписывает его кошельком (EIP-191), так что hello доказывает, какому кошельку он принадлежит.
- `sealFrame`/`openFrame`:
  - ECDH между двумя сессионными ключами, затем HKDF-SHA256, затем AES-256-GCM со случайным 12-байтовым nonce и заголовком в качестве AAD;
  - payload содержит адрес `to`, который проверяет получатель;
  - `openFrame` на любую ошибку бросает одну общую ошибку.
- `chunkFrame`/`FrameReassembler` разбивают кадры на BLE-записи (`frameId|index|count|data`). Реассемблер ограничен по количеству, размеру и возрасту кадров.

#### `peripheralEvents` (`src/services/ble/peripheralEvents.ts`)

Читает нативное событие `onWrite` библиотеки peripheral напрямую — по причинам, описанным в разделе «Особенности BLE-библиотек».

## Поток данных и тонкие места

- **Запуск.** Модуль стора вызывает `hydrate()` при первом импорте и экспортирует этот промис как `storeReady` (никогда не отклоняется). `MessengerService.enqueueReceive` дожидается его перед сохранением чего-либо: `hydrate()` заменяет чаты и сообщения в памяти и скрыл бы сообщение, сохранённое до его завершения. При этом выполняется `DatabaseService.init()`, затем автоудаление (`runRetentionCleanup`, если срок выбран), и в память загружаются все чаты с сообщениями, так что любой импорт стора обращается к БД.
- **Порядок записи.** `addMessage(chatId, message, { countUnread?, optimistic? })`:
  - по умолчанию сначала сохраняет в БД, затем обновляет стор (входящие сообщения, `createChat`); `countUnread: false` — для восстановленной истории;
  - с `optimistic: true` (собственные исходящие сообщения из `MessengerService`) сначала обновляет стор, затем сохраняет; если запись в БД бросает исключение, сообщение удаляется (всё, что пришло за это время, сохраняется; превью чата откатывается на последнее оставшееся сообщение или на прежнее значение), исключение пробрасывается дальше, ничего не отправляется, а `ChatScreen` возвращает текст в поле ввода;
  - статус становится `sent` только после того, как сеть приняла сообщение (`settleStatus`), иначе `failed`/`mesh`;
  - `createChat(name, peerAddress?)` тоже сначала сохраняет в БД и возвращает новый `Chat`.
- **Получатели.** XMTP требует `Chat.peerAddress`. `AddContactScreen` проверяет адрес и приводит его к контрольной сумме EIP-55 локально через `ethers` (`normalizePeerAddress`), без сетевых запросов и без проверки `canMessage`; сеть нужна только для имени `.eth` (см. `EnsService`). Если чат с таким адресом уже существует, экран открывает его, а не создаёт дубликат.
- **Адресная книга.** `store.contacts` — `{ адрес в нижнем регистре: ник }`, загружается в `hydrate`. **Ник записывается прямо в `chats.name`**, а не подставляется при отрисовке: это имя читают поиск, уведомления, `CreateGroupScreen` и аватары, и каждому из них понадобился бы отдельный поиск в `contacts`. `store.saveContact` сначала пишет в SQLite, затем обновляет `contacts` и имя личного чата; `store.createChat` подставляет ник, если адрес уже есть в книге, поэтому чат от входящего сообщения (mesh или XMTP) сразу получает ник. Группы не переименовываются; автора в группе `MessageBubble` ищет в `contacts` своим селектором. Ник виден только на этом телефоне и никуда не отправляется. Ник меняют и удаляют в `ContactList`: `store.deleteContact` убирает запись и возвращает личному чату короткий адрес (`shortAddress` от адреса чата, как при создании), а чат и сообщения не трогает. Группы не меняются.
- **Закрепление.** `store.setChatPinned` сначала пишет в SQLite (при ошибке экран не меняется), затем пересортировывает `chats` (см. `chatOrder`). Saved Messages закрепить нельзя: он и так всегда первый. Закреплённый архивный чат виден только в архиве и там стоит сверху. В экспорт `isPinned` и `lastMessageAt` попадают вместе с остальными полями чата. У демо-чатов нет адреса, поэтому отправка им в онлайне заканчивается статусом `failed`.
- **Saved Messages.** `DatabaseService.init()` всегда вставляет этот чат (`INSERT OR IGNORE`) и не учитывает его при решении, заполнять ли демо-данные. `MessengerService.sendMessage` сохраняет сообщения для него как `sent` и возвращается до проверки сети: ни XMTP, ни mesh. `peerAddress` у него нет.
- **Медиа-сообщения.** У `Message` есть поля `mediaUrl` (абсолютный путь `file://` в папке медиа приложения), `mediaKind` (`image`/`video`/`audio`/`file`), `mediaName`, `mediaMime`, `mediaSize`; они хранятся в одноимённых колонках `messages` (в старые базы добавляются через `addColumnIfMissing`). `text` — подпись, для файла без подписи `''`. `ChatScreen.attach` выбирает файл, вызывает `MessengerService.sendMediaMessage` и показывает `Alert` («Файл не отправлен») с текстом `MediaSendError` или общей фразой для любой другой ошибки (никогда не исходную ошибку). Входящие XMTP-файлы сохраняет `receiveXMTPMessage`, рисует тот же `MediaContent`.
- **Архив.** `chats.isArchived` (INTEGER 0/1) и `Chat.isArchived`. `store.setChatArchived` сначала пишет в SQLite. Архивные чаты остаются в архиве при поступлении сообщения, а их счётчики непрочитанных видны только на вкладке «Архив». Saved Messages архивировать нельзя.
- **Удаление сообщения.** `ChatScreen` → долгое нажатие → меню → `store.deleteMessage(chatId, id)`. Сначала удаление из SQLite (при ошибке UI не меняется), затем из стора; `lastMessage` чата переносится на новое последнее сообщение (или `''`; стор вычисляет его через `previewText` и передаёт в `DatabaseService.deleteMessage(chatId, id, lastMessage)`). Файл вложения удаляется после этого, по возможности. Удаление только локальное: у собеседника копия остаётся.
- **Скрытый режим (незаметное чтение).** `hiddenRead` в сторе — один глобальный флаг, только в памяти (после перезапуска выключен). `setCurrentChat` вызывает `markChatRead` (счётчик непрочитанных → 0 в сторе и в SQLite через `setUnreadCount`), если `hiddenRead` не включён. Пока он включён, входящие сообщения увеличивают счётчик даже в открытом чате; выключение помечает открытый чат прочитанным. Собственные сообщения счётчик не увеличивают. Квитанций о прочтении пока нет, поэтому режим влияет только на локальный бейдж непрочитанных; статус `read` по-прежнему никогда не устанавливается.
- **Очередь повторов.** Исходящие сообщения со статусом `failed` и `mesh` повторно отправляются через XMTP функцией `flushPendingMessages` каждый раз, когда телефон оказывается онлайн (в том числе при старте приложения), так что постоянно падающее сообщение пробуется при каждом переподключении. Повторов по таймеру пока нет. Для mesh-отправки телефон получателя должен быть в зоне досягаемости с открытым приложением именно в этот момент.
- **Выход из аккаунта.** Деструктивен и необратим. `DatabaseService.reset()` очищает `messages`/`chats`/`contacts` и заново создаёт Saved Messages. Демо-чаты заполняются, только если таблицы `chats` ещё не было, поэтому после выхода они не возвращаются. Старая база XMTP удаляется, только если в этом запуске была открыта сессия; иначе файл остаётся на диске, но прочитать его нельзя, так как ключ удалён.
- **Дубликаты (Bluetooth + XMTP).** Один и тот же текст может прийти дважды: по mesh и, после повтора отправителем, через XMTP. XMTP присваивает собственный id, отличный от id, созданного приложением отправителя, поэтому id должен передаваться вместе с сообщением:
  - исходящий XMTP-текст отправляется как `HybridText` (`XMTPService.sendMessage(client, address, text, messageId)`), а `toIncomingMessage` читает его в `IncomingXMTPMessage.senderMessageId`;
  - оба пути приёма сохраняют такое сообщение под `senderMessageId(from, id)` = `mesh-<from lowercase>-<id>` (префикс исторический; теперь он означает «несёт собственный id отправителя») и перед сохранением проверяют `isStored`: сначала стор, затем `DatabaseService.messageExists(id)`. Проверка выполняется до создания чата, а адрес отправителя входит в ключ, чтобы один собеседник не мог пересечься по id с другим;
  - сохраняется копия, пришедшая первой (`mesh` или `sent`);
  - сообщения без id отправителя (обычный XMTP-текст из других приложений, вложения, всё более старое) сохраняют id `xmtp-<xmtp id>` и дедуплицируются только сами с собой;
  - mesh не передаёт файлы, поэтому дублироваться может только текст;
  - догоняющая синхронизация (`newestXMTPTimestamp`) теперь начинается после самого нового _входящего сообщения со статусом `sent`_, поскольку XMTP-тексты с id отправителя больше не имеют префикса `xmtp-`.
- **Спам.** Любой может написать на ваш адрес через XMTP, и это создаст чат (согласия / белого списка пока нет) — так же, как в mesh. То же с группами: вас может добавить в XMTP-группу кто угодно, и её чат появится **под названием, которое выбрал создатель** (очищенным, но это может быть, например, имя вашего контакта). От чата 1:1 группу отличают иконка группы и «N участников»; пометки «кто вас добавил» и шага подтверждения пока нет.
- **Реакции.** `store.applyReaction(chatId, messageId, reactor, emoji | null)` выполняется строго по одной (очередь на уровне модуля: нажатие и входящая реакция иначе обе начали бы с одного и того же старого значения), ждёт ещё не сохранённое оптимистичное сообщение и ищет сообщение в памяти, а если его там нет — в SQLite (`getMessageReactions`), причём **только внутри `chatId`**: собеседник из одного чата не может, угадав id, ставить реакции на сообщения других чатов. Сначала запись в базу, затем память; если такого сообщения в чате нет, возвращается `false`. Ограничения:
  - реакции не повторяются (нет сети или ошибка — реакция только у вас) и не ходят по Bluetooth;
  - применяются в порядке поступления, а не по времени отправки;
  - **реакции на файлы и голосовые не синхронизируются**: отправитель хранит файл под id приложения, получатель — как `xmtp-<id>` (у файлов нет id приложения), и ни одна сторона не находит id другой. Исправить можно, сохраняя XMTP-id, который возвращает `send` для своих файлов, или отправляя файлы с id приложения;
  - у демо-сообщений нет ничего, на что сослаться.
- **Групповые чаты.** У `Chat` с `groupId` (и `participants` — остальными участниками) нет `peerAddress`. `store.createGroupChat(name, groupId, participants)` и `store.updateGroupChat(chatId, name, participants)` сначала пишут в базу; есть помощник `isGroupChat(chat)`. Состав группы на экране — копия из последнего `groupUpdate` или первого сообщения; сеть специально не опрашивается. Интерфейса для добавления и удаления участников, переименования и выхода из группы пока нет, история групп не входит в `syncHistory`.
- **Входящие mesh-чаты.** Любой человек поблизости с этим приложением может начать чат; он автоматически создаётся под его адресом.
- **Счётчики непрочитанных.** Приращения от новых сообщений существуют только в памяти; в БД значение попадает, только когда чат помечается прочитанным (`setUnreadCount`). `currentChatId` устанавливается при монтировании `ChatScreen` и сбрасывается (`setCurrentChat(null)`) при размонтировании, так что сообщения, пришедшие при закрытом чате, увеличивают счётчик.
- **Идентификатор отправителя.** Исходящие сообщения используют жёстко заданный `senderId: 'me'`, и `ChatScreen` по нему отличает свои пузыри от входящих. Входящие mesh-сообщения используют адрес кошелька отправителя.

## Заметки после аудита: что легко сломать снова

- **FlashList переиспользует компоненты строк**: тот же смонтированный компонент получает пропсы другого элемента, поэтому локальное состояние, привязанное к элементу, должно сбрасываться для каждого элемента.
  - `MessageBubble` запускает пружинное появление и `onShown` в `useLayoutEffect` с ключом `message.id` (а не «один раз при монтировании») и останавливает анимацию при очистке;
  - `MessageText` и `MediaContent` получают `key={`text-…`}`/`key={`media-…`}` на каждое сообщение (раскрытый спойлер или открытый просмотрщик не должны переходить на другое сообщение);
  - `SwipeableRow` получает `key={item.id}` (открытая строка не должна переехать на другой чат);
  - любой новый компонент с состоянием внутри строки списка требует того же (или `useRecyclingState` из FlashList). Тесты: `listRecycling.test.tsx`.
- **Двойные нажатия.** Состояние, установленное в обработчике, не видно второму нажатию в том же кадре. `ChatScreen` читает черновик из `draftRef` (очищается синхронно) и защищает отправку вложения флагом `attaching`; `AddContactScreen` защищён флагом `submitting` и читает `useChatStore.getState().chats` в момент отправки формы (он больше не подписан на `chats` и не перерисовывается на каждое сообщение).
- **Асинхронные результаты после закрытия.** `ProfileScreen` игнорирует seed-фразу, пришедшую после закрытия окна (счётчик `seedRequest`), так что фраза никогда не остаётся в состоянии за закрытым модальным окном. Он и `OnboardingScreen` не запускают таймер «скопировано» после размонтирования.
- **Гонка оптимистичного удаления.** `store.deleteMessage` сначала дожидается ещё не завершённого оптимистичного сохранения этого сообщения (карта `unsaved` хранит промис сохранения); раньше удаление выполнялось первым, а вставка возвращала сообщение после перезапуска.
- **SQLite** работает в режиме WAL (`PRAGMA journal_mode = WAL; synchronous = NORMAL`, устанавливается в `init()` после проверки «новая ли база»): запись не блокирует чтение. Все запросы обслуживаются индексами, перечисленными в заголовочном комментарии `DatabaseService`.
- **Подписки и таймеры, которые нужно освобождать**, и где это происходит: NetInfo и `AppState` — в `stopServices`; XMTP-стрим и его таймер переоткрытия — функцией остановки из `listenForMessages`; повтор запуска XMTP — в `stopReceivingXMTP`; таймер relay-обхода и подписка на состояние Bluetooth — в `MeshService.stop`; слушатели `Keyboard`/`AppState` и таймер прокрутки — в эффектах `ChatScreen`; таймеры «скопировано» — в `ProfileScreen`/`OnboardingScreen`. Таймеры уровня модуля вызывают `unref?.()`, чтобы Jest мог завершиться.
- **Комментарии.** Ключевые файлы (`XMTPService`, `MeshService`, `MeshCrypto`, `MeshRelayCrypto`, `IPFSService`, `WalletService`, `DatabaseService`, `MessengerService`, `useChatStore`) начинаются с блока на русском, объясняющего, _почему_ устройство именно такое, а в неочевидных местах есть русские комментарии; более старые английские комментарии оставлены. При изменении кода поддерживайте актуальность и тех и других; новые комментарии с объяснением причин пишите на русском.
- **Тесты аудита:** «double taps (audit)» в `ChatScreen.test.tsx` и `AddContactScreen.test.tsx`, «seed phrase races (audit)» в `ProfileScreen.test.tsx`, «store races (audit)» в `optimisticSend.test.ts`, «Bluetooth switched off and on (audit)» в `MeshService.test.ts` (`setBluetoothState` из `__mocks__/fakeRadio.ts` переключает `radio.bluetoothState`, останавливает рекламу и вызывает всех слушателей `onStateChange`; мок ble-plx теперь реализует `onStateChange`), «XMTP stream that fails to start (audit)» в `MessengerNetworking.test.ts`, тест WAL в `DatabaseService.test.ts`, «in-memory cache (audit)» в `WalletService.test.ts` и `listRecycling.test.tsx`.

## Особенности BLE-библиотек

`react-native-ble-plx` работает только в роли central: по его README он не поддерживает связь телефон–телефон. Роль peripheral выполняет `react-native-multi-ble-peripheral` 0.1.8, но в нём есть ошибки. Код обходит их без патча:

- На Android нативное событие `onWrite` передаёт `id` строкой, а JS-класс `Peripheral` сравнивает его через `===` с числом. Поэтому событие `'write'` на Android никогда не срабатывает. Используйте `subscribeToWrites`.
- Имена полей `onWrite` различаются по платформам (`characteristic` на Android, `characteristicUUID` на iOS).
- Длинное чтение на Android игнорирует `offset`. Каждое читаемое значение должно быть не больше 20 байт — как в hello из пяти частей.
- iOS никогда не отвечает на write request. Используйте только write-without-response.

## Разрешения

- **Геолокация** (`LocationService`). Android объявляет `ACCESS_FINE_LOCATION` и `ACCESS_COARSE_LOCATION` **без** `maxSdkVersion` (раньше они были ограничены API 30 только ради BLE), так что разрешение на геолокацию теперь объявлено в каждой установке — это нужно указать в анкете безопасности данных Google Play. `tools:node="replace"` перекрывает записи библиотек. Оба разрешения запрашиваются в runtime только когда пользователь выбрал «Геолокация»; сканирование BLE на API 31+ по-прежнему объявлено с `neverForLocation`. В iOS есть `NSLocationWhenInUseUsageDescription` («Местоположение нужно, только когда вы сами отправляете геолокацию в чат.»); фоновой геолокации нет.

- **Микрофон.** Android объявляет `RECORD_AUDIO` (запрашивается в runtime при нажатии на микрофон); в iOS есть `NSMicrophoneUsageDescription`.
- **Вложения** не требуют runtime-разрешений: фото-пикер Android и `PHPicker` в iOS работают вне процесса приложения. `NSPhotoLibraryUsageDescription` в `Info.plist` всё равно есть. Выбор документов — `@react-native-documents/picker`; `react-native-document-picker` переименован и устарел.
- **iOS и CocoaPods.** После добавления нативных модулей (`react-native-fs`, `react-native-share`, `react-native-geolocation-service`, `react-native-image-picker`, `@react-native-documents/picker`, `expo-file-system`, `@react-native-async-storage/async-storage`, `@notifee/react-native`, `react-native-haptic-feedback`, `react-native-reanimated` + `react-native-worklets`, `@shopify/flash-list`, `@react-native-community/blur`, `react-native-video`) нужно выполнить `bundle exec pod install`. На Linux-машине разработки это не запускалось (нет Ruby/CocoaPods, а сборка требует macOS). `ios/Podfile` готов: `platform :ios, '16.4'` (`IPHONEOS_DEPLOYMENT_TARGET` в проекте Xcode тоже 16.4), `use_expo_modules!`, автолинковка через `expo-modules-autolinking`.
- **Строки `ios/HybridMessenger/Info.plist`** (на русском, показываются в системных запросах разрешений): `NSMicrophoneUsageDescription` (голосовые сообщения), `NSBluetoothAlwaysUsageDescription` (офлайн Mesh), `NSPhotoLibraryUsageDescription` (выбор фото), `NSPhotoLibraryAddUsageDescription` («Разрешите сохранять полученные фотографии»). Приложение пока не сохраняет в фотобиблиотеку; этот ключ — заготовка, и Apple может задать о нём вопрос на ревью, если он так и останется неиспользуемым.
- **Уведомления.** Android объявляет `POST_NOTIFICATIONS` (запрашивается в runtime на API 33+ функцией `initNotifications` при запуске сервисов); iOS запрашивает через `requestPermission` notifee. Notifee 9 приносит собственный локальный Maven-репозиторий (`node_modules/@notifee/react-native/android/libs`), который подключает его же `build.gradle`.
- **Bluetooth на Android** (`AndroidManifest.xml`): `BLUETOOTH_SCAN` (`neverForLocation`), `BLUETOOTH_CONNECT` и `BLUETOOTH_ADVERTISE`, запрашиваются в runtime на API 31+. Устаревшие `BLUETOOTH`/`BLUETOOTH_ADMIN` ограничены API 30 через `tools:replace`, потому что BLE-библиотеки объявляют их без ограничения. `bluetooth_le` — `required="false"`.
- **Bluetooth на iOS** (`Info.plist`): `NSBluetoothAlwaysUsageDescription`.

## Безопасность

- **Ключи.** Приватный ключ кошелька и ключ шифрования БД XMTP (32 байта, должен оставаться неизменным между запусками) хранятся только в `react-native-keychain` с `WHEN_UNLOCKED_THIS_DEVICE_ONLY` и `AES_GCM_NO_AUTH`. Никогда не пишите их в логи, в сообщения об ошибках, в SQLite или стор. То же относится к тексту сообщений в логах.
- **Bluetooth.** По Bluetooth не передаётся ничего читаемого: только публичные ключи, подписи и шифротекст AES-GCM. Сессионный ключ mesh эфемерный (только в памяти, новый при каждом запуске). Hello считается доверенным только по подписи кошелька, а не по тому, что заявляет устройство.
- **Голосовые сообщения** записываются только в собственное хранилище приложения. Микрофон открыт только между двумя нажатиями (или до 2-минутного лимита, или до закрытия чата), ничего не выгружается, и единственный путь наружу — обычная отправка вложения через XMTP. Временный файл записи удаляется после отправки. Единственное логирование — собственные строки `console.log` библиотеки записи (они печатают путь к файлу); никогда не добавляйте в логи аудиоданные или содержимое файлов.
- **Сеть.** Приложение не должно выполнять сетевых запросов, кроме как через XMTP, **с двумя намеренными исключениями: IPFS для файлов больше 700 КБ** (загрузка на IPFS-узел при отправке, скачивание через шлюз при приёме, см. `IPFSService`) **и поиск имени ENS** (см. ниже).
  - Туда уходят только шифротекст и CID; ключ передаётся только внутри сквозь-зашифрованного XMTP-сообщения.
  - Эти хосты видят IP-адрес телефона, а полученный IPFS-файл скачивается автоматически (до 10 МБ каждый), поэтому любой, кто может вам написать, может заставить телефон запросить CID со шлюза.
  - Адреса узлов — только https; CID проверяется по формату до подстановки в URL.
  - Никаких API-ключей в коде: ключ IPFS, если он есть, передаётся в runtime через `configureIPFS` и хранится только в памяти (если его когда-нибудь понадобится сохранять — храните в keychain).
  - ENS: запрос к публичному узлу Ethereum уходит только когда пользователь ввёл имя `.eth` и нажал «Добавить». Узел видит IP телефона и имя. Его ответ не проверяется криптографически, поэтому адрес показывается на подтверждение. Адрес сохраняется один раз: смена владельца имени не перенаправит уже начатую переписку. CCIP-read выключен, чтобы резолвер не мог направить телефон на произвольный хост.
  - По той же причине отключены изображения в markdown (см. `markdown.ts`) и в карточках геолокации нет тайлов карты (`LocationService`); «Открыть в картах» передаёт координаты приложению карт (или браузеру) только по нажатию пользователя.
- **Экспорт и автоудаление.** Экспорт — единственный способ вынести переписку с телефона целиком, и файл не зашифрован: приложение предупреждает об этом и само файл никуда не отправляет, отдаёт его системному меню «Поделиться». Ключи и seed-фраза в экспорт не попадают. Копия в кэше удаляется при следующем экспорте или запуске. Автоудаление стирает данные только на этом телефоне.
- **Геолокация и группы.** Отправленная геолокация — точное местоположение пользователя; она защищена ровно так же, как чат, в который ушла (по mesh курьеры несут её запечатанной, как любой текст). Названия групп и списки участников приходят из сети и очищаются (`cleanGroupName`, проверка адресов), как любые входящие данные; реакции — закрытый набор эмодзи и затрагивают только сообщения того чата, откуда пришли.
  - `NetworkService` вызывает `NetInfo.configure({ reachabilityShouldRun: () => false })`, потому что иначе NetInfo пингует `clients3.google.com`. При выключенной проверке iOS сообщает `isInternetReachable: null`, что при `isConnected` = true трактуется как онлайн.
- **Входные данные.** Всё входящее проверяется до сохранения: текст mesh ограничен 4096 символами, XMTP — 16384, id — 128; имена вложений очищаются, MIME-типы проверяются; адреса берутся из mesh-подписи или из идентификационных данных XMTP и проходят `isAddress`; каждый SQL-запрос использует связанные параметры. Логи содержат только причины ошибок, но не текст сообщений, имена, ключи или содержимое файлов.
- **Резервная копия личности.** Поскольку ключи хранятся с `THIS_DEVICE_ONLY`, личность теряется при сбросе или замене устройства. Единственная резервная копия — seed-фраза на экране профиля (`FLAG_SECURE` / блокировка скриншотов не установлены, поэтому экран предупреждает пользователя). Никогда не пишите фразу или ключ в логи и не включайте их в сообщения об ошибках.

## Тестирование

Jest использует `@react-native/jest-preset`, тесты лежат в `__tests__/`.

### Моки нативных модулей

`jest.config.js` подменяет нативные модули моками:

- `@op-engineering/op-sqlite` → `__mocks__/op-sqlite.ts`. Его `execute` возвращает пустые строки, а `transaction` — пустой `jest.fn()`, который никогда не вызывает колбэк, поэтому заполнение демо-данными и `insertMessage` в тестах ничего не делают. Для проверок сохранения используйте шпионы на `DatabaseService`.
- `react-native-keychain` → `__mocks__/react-native-keychain.ts`, хранилище в памяти на `globalThis`, переживающее `jest.resetModules()`. Между тестами вызывайте `__resetStore()`.
- `@xmtp/react-native-sdk` → `__mocks__/xmtp-react-native-sdk.ts`, минимальная заглушка (настоящий SDK Jest загрузить не может). `XMTPService.test.ts` переопределяет её собственным `jest.mock`. Заглушка экспортирует `encryptAttachment` как `jest.fn()`.
- `@react-native-community/netinfo` → собственный `jest/netinfo-mock.js` пакета. Его `addEventListener` возвращает `jest.fn()` для отписки; тесты вызывают полученного слушателя вручную.
- `react-native-ble-plx`, `react-native-multi-ble-peripheral` и `src/services/ble/peripheralEvents` → моки на общем радио в памяти (`__mocks__/fakeRadio.ts`). Каждый мок при загрузке привязывается к `radio.self`. `MeshService.test.ts` загружает несколько «телефонов» через `jest.isolateModules`, у каждого свой мок кошелька, и проверяет `radio.writes`/`radio.reads` на наличие читаемых данных в эфире. `peripheralEvents.test.ts` тестирует настоящую обёртку, импортируя её с суффиксом `.ts`, что обходит маппинг.
- `react-native-audio-recorder-player` → `__mocks__/react-native-audio-recorder-player.ts` (`jest.fn()` рекордера и перечисления, которые импортирует `VoiceService`). Тесты берут слушателя, переданного в `addRecordBackListener` / `addPlayBackListener`, из `mock.calls` и вызывают его вручную. `ChatScreen.test.tsx` мокает `VoiceService` через `...jest.requireActual` и переопределяет только `startRecording`/`stopRecording`/`cancelRecording`.
- `@react-native-async-storage/async-storage` → `__mocks__/async-storage.ts`, map в памяти на `globalThis` с методами `jest.fn` и `__resetStore()`.
- `expo-clipboard` → `__mocks__/expo-clipboard.ts`.
- `expo-file-system/legacy` → `__mocks__/expo-file-system-legacy.ts` (map `files` в памяти; `documentDirectory` = `file:///data/documents/`, `cacheDirectory` = `file:///data/cache/`).
- `react-native-image-picker` → `__mocks__/react-native-image-picker.ts`, `@react-native-documents/picker` → `__mocks__/react-native-documents-picker.ts` (пикеры — `jest.fn`).
- `rn-emoji-keyboard` → `__mocks__/rn-emoji-keyboard.tsx`, заглушка (таймеры настоящего пикера переживают тест и роняют Jest). Пока `open` = true, рендерит View с `testID="emoji-picker"`, несущий `onClose`/`onEmojiSelected`.
- `@notifee/react-native` → `__mocks__/notifee.ts` (`jest.fn` для `requestPermission`/`createChannel`/`displayNotification`/`onBackgroundEvent` и перечисления). `AppState.currentState` в jest-пресете RN — это `jest.fn`, то есть **не** `'active'`, поэтому пути приёма в тестах вызывают `displayNotification`, если тест не установит `AppState.currentState = 'active'`.
- `react-native-haptic-feedback` → `__mocks__/react-native-haptic-feedback.ts` (`trigger` — `jest.fn`).
- `@react-native-community/blur` → `__mocks__/react-native-community-blur.tsx` (`View`, сохраняющий пропсы blur).
- Reanimated: `jest.config.js` использует собственный Jest-резолвер Reanimated (`resolver: react-native-reanimated/jest/resolver.js`, который заставляет его и `react-native-worklets` загружать ненативный код) и отображает `react-native-reanimated` на его `mock.js` (`useSharedValue`/`useAnimatedStyle` выполняются сразу, `createAnimatedComponent` — тождественная функция).
- `react-native-video` → `__mocks__/react-native-video.tsx` (`View`, сохраняющий пропсы; `mockSeek` доступен через ref, тесты вызывают `onEnd`/`onError` из пропсов).
- `react-native-fs` → `__mocks__/react-native-fs.ts` (файлы в памяти, `files` — `Map`, `CachesDirectoryPath` = `/data/cache`), `react-native-share` → `__mocks__/react-native-share.ts` (`open` — `jest.fn`, сразу резолвится).
- `react-native-geolocation-service` → `__mocks__/react-native-geolocation-service.ts` (`requestAuthorization`/`getCurrentPosition` — `jest.fn`; по умолчанию отвечает координатами Москвы; ответ задаётся через `mockImplementation(success => …)` или `(_, failure) => failure({ code })`).
- FlashList: `setupFiles` загружает `@shopify/flash-list/jestSetup.js` (задаёт FlashList фиксированный размер 400×900, так что в тестах элементы действительно рендерятся). FlashList прокручивает через внутренний `ScrollView`, поэтому тесты прокрутки шпионят за `ScrollView.prototype.scrollTo` (мок `ScrollView` в jest-пресете RN его имеет).

### Правила написания тестов

- `App.test.tsx` дополнительно мокает `react-native-safe-area-context` (настоящий провайдер ничего не рендерит, пока не придут нативные отступы), `@react-navigation/native` (`NavigationContainer` — сквозной, `useNavigation` — заглушка) и `@react-navigation/native-stack` (рендерит только экран `initialRouteName` и записывает пропсы каждого экрана в `mockScreens`), чтобы проверять выбор первого экрана.
- Тесты, загружающие `MessengerService`, должны мокать `MeshService` с `start`, `stop` и `forgetQueuedMessage` (и `XMTPService` с `syncHistory`, если тест проходит через сценарий смены сети).
- Моки `MediaService` должны раскрывать `jest.requireActual`, чтобы `kindFromMime`/`safeFileName` оставались настоящими. Тесты, мокающие сам `MediaService`, должны также предоставить `deleteMedia`, потому что его импортирует стор.
- `DatabaseService.test.ts`: мок op-sqlite выдаёт новое соединение на каждый `open()`; берите последнее из `open.mock.results` и задавайте его `transaction` реализацию, чтобы SQL выполнялся.
- Фабрики `jest.mock` могут ссылаться только на переменные с префиксом `mock`.
- Тесты, которые мокают `XMTPService` для групповых сценариев, должны предоставить `cleanGroupName`, `MAX_GROUP_MEMBERS` и `GroupMembersUnreachableError` (берите их из `jest.requireActual`).
- `ChatScreen.test.tsx` в `beforeEach` шпионит за `AppState.addEventListener`, потому что `jest.restoreAllMocks()` стирает `jest.fn`, который туда ставит React Native.
- `XMTPService`, `WalletService` и `MeshService` кешируют незавершённое или загруженное состояние на уровне модуля. Тесты, которым нужно свежее состояние, используют `jest.resetModules()` и `require()`.
- Любой тест, рендерящий `App`, запускает `hydrate()` и в итоге получает пустой стор.
- При добавлении ESM-only зависимости может понадобиться добавить её в `transformIgnorePatterns` в `jest.config.js` (`@shopify/flash-list` добавлен туда по этой причине).

### Карта тестов

- **Гонки и граничные случаи (аудит):** «races and edge cases» в `MessengerService.test.ts` (стрим остановлен во время запуска, фон/передний план, повторный запуск отправки очереди, ошибка записи статуса, осиротевшие файлы, враждебный MIME), «starting and stopping» в `MeshService.test.ts`, тест неудачного переоткрытия в `XMTPService.test.ts`, тесты прогрева/отмены в `VoiceService.test.ts`, тесты фона/двойного нажатия/размонтирования в `ChatScreen.test.tsx`, «leaving a chat» в `chatStoreActions.test.ts`, тесты индексов, демо-данных и атомарного сброса в `DatabaseService.test.ts`. Остальные тесты аудита перечислены в разделе «Заметки после аудита».
- **Голосовые и дубликаты:** `VoiceService.test.ts`, `VoicePlayer.test.ts`, `HybridTextCodec.test.ts`, «voice messages» в `ChatScreen.test.tsx`, «message ids (HybridText)» в `XMTPService.test.ts`, «duplicates between Bluetooth and XMTP» в `MessengerService.test.ts`, `messageExists` в `DatabaseService.test.ts`.
- **Онбординг:** `OnboardingService.test.ts`, `OnboardingScreen.test.tsx`, `App.test.tsx`.
- **Пагинация и переход на mesh:**
  - `messagePagination.test.ts` — `hydrate` загружает страницу 0 из 50, offset-ы `loadOlderMessages`, порядок, дедупликация, конкурентность, ошибки;
  - «getMessagesForChatPaginated» в `DatabaseService.test.ts` — аргументы SQL `[chatId, limit, offset]`;
  - «fallback from XMTP to the mesh» в `MessengerService.test.ts` — исключение XMTP / XMTP не стартует / таймаут на фейковых таймерах → вызывается `MeshService.sendMessage`; оба пути упали → `failed`;
  - тесты инвертированного списка / `onEndReached` в `ChatScreen.test.tsx` — список рендерится от новых к старым, поэтому тесты, читающие порядок пузырей, ожидают обратный порядок.
- **Приём, очередь, выход из аккаунта:** `XMTPService.test.ts` («receiving messages»: фейковый стрим с `streamAllMessages`, `syncAllConversations`, `listDms`), `MessengerService.test.ts` (`receiveXMTPMessage`, `receiving over XMTP`, очередь повторов, наблюдение за сетью), `NetworkService.test.ts`, `AccountService.test.ts`, `ProfileScreen.test.tsx`, блоки про seed-фразу в `WalletService.test.ts`.
- **Функции чата:** `chatStoreActions.test.ts` (удаление, скрытое чтение, счётчики непрочитанных), `ChatScreen.test.tsx` (markdown/спойлеры, меню долгого нажатия на обеих платформах через установку `Platform.OS` — тесты управляют встроенными меню через пропсы `MessageActionsSheet`, `action-delete`, `action-photo`; кнопка скрытого режима, эмодзи), `ChatListScreen.test.tsx` (закреплённое Saved Messages), `DatabaseService.test.ts`, `MediaService.test.ts`, `SwipeableRow.test.tsx`, блоки про медиа и архив в тестах стора, экранов, `XMTPService` и `MessengerService`, блок про Saved Messages в `MessengerService.test.ts`.
- **Сеть:**
  - `NotificationService.test.ts` — без текста, тишина на переднем плане, отказ в разрешении, очистка имени, канал;
  - `IPFSService.test.ts` — шифрование туда-обратно / подмена, проверка CID и ключа, загрузка отправляет только шифротекст и без ключа, заголовок авторизации только при настройке, HTTP-ошибки, удаление временного файла, лимиты размера при скачивании; `fetch` подменяется на `globalThis`; там же тесты `IPFSFileCodec`;
  - `MeshRelayCrypto.test.ts` — конверты, теги, кадры, восстановление ключа кошелька;
  - `MeshRelay.test.ts` — телефоны на фейковом радио, у каждого мок relay-части `DatabaseService` в памяти (через `jest.doMock` внутри `isolateModules`): постановка в очередь, прямая доставка при обходе или следующей отправке, передача курьеру и доставка, хранение и пересылка со счётчиком хопов, лимит хопов, отсутствие повторной передачи, истечение срока, отсутствие читаемых данных в эфире. Сканирования, завершающиеся по таймеру, выполняются на фейковых таймерах, которые также сдвигают `Date`;
  - «large files over IPFS» и «syncHistory» в `XMTPService.test.ts` (там `IPFSService` замокан с `mockUploadEncryptedFile`);
  - `MessengerNetworking.test.ts` — синхронизация истории один раз на кошелёк / пропуск на устройствах с собственной историей / повтор после ошибки, собственные сообщения истории, уведомления из обоих путей приёма без текста, скачивание из IPFS / ошибка / ограничение размера, статус relay-очереди и `forgetQueuedMessage`.
- **Интерфейс:** `PressableScale.test.tsx` (пропсы передаются дальше, колбэки нажатия, `[стиль вызывающего, анимированный стиль]` в покое = opacity 1 / scale 1), `Haptics.test.ts`, «feel: haptics, glass header, list and input» в `ChatScreen.test.tsx`, «list and rows» в `ChatListScreen.test.tsx`, переход со сдвигом в `App.test.tsx`, `optimisticSend.test.ts` (пузырь виден как `pending` до ответа SQLite и сети, `sent` только после сети, откат при неудачном сохранении сохраняет сообщения, пришедшие за это время, offset пагинации пропускает несохранённые сообщения, неоптимистичный `addMessage` по-прежнему сначала сохраняет).

- **Поиск, автоудаление, экспорт:**
  - `chatSearch.test.tsx` — `filterChats` (регистр, кириллица, превью, части слов, порядок, пустой запрос) и строка поиска в `ChatListScreen` (фильтрация при вводе, «Ничего не найдено», кнопка очистки, поиск внутри вкладки архива);
  - `retention.test.ts` — настройка в AsyncStorage, граница `retentionCutoff`, `runRetentionCleanup` (ничего при «Никогда», удаление файлов, ошибки файлов), SQL `deleteMessagesOlderThan` в транзакции (очередь ретрансляции, превью чатов, пустой чат, некорректная граница), очистка в `hydrate` до загрузки и устойчивость к её ошибке, отказ сохранять старые XMTP-сообщения, начало догона не раньше границы. Соединение op-sqlite тест запоминает в `beforeAll`, потому что `jest.clearAllMocks()` стирает историю вызовов `open()`;
  - `exportAndSettings.test.tsx` — состав JSON (без путей, `chatId` и счётчиков), запись в кэш и `Share.open`, удаление файла через `removeExportFile`, ошибки; `SettingsScreen` (секция «Приватность», сохранённый выбор, подтверждение перед удалением, «Никогда» без подтверждения, предупреждение перед экспортом, общая ошибка экспорта).
- **Данные и хранилище, видео:** `mediaStorage.test.tsx` — срок для медиа, порядок «база, потом файлы», `clearMediaCache`, `forgetMediaFiles`, счётчики трафика, заглушка «Файл удален» по всем типам и при ошибке показа, `VideoMessage` (карточка без плеера, открытие, Play/Pause, конец видео, закрытие, ошибки), `DataStorageSection` (размеры, подтверждения, двойное нажатие, общая фраза при ошибке), SQL `detachMediaOlderThan`/`getStorageUsage` и исключение Saved Messages. Там же: «never resends a message whose file was removed» и счётчики трафика в `MessengerService.test.ts`, «hydrate removes expired files…» в `retention.test.ts`, заглушка в пузыре в `ChatScreen.test.tsx`.
- **Контакты и закрепление:**
  - `EnsService.test.ts` — нормализация, омоглифы, офлайн без запросов, CCIP-read выключен, переход на запасной узел, таймаут узла, окончательный ответ «имени нет» (и `null`, и `ResolverNotFound`), сбой всех узлов, имя не попадает в логи. Настоящий `ethers`, подменён только `JsonRpcProvider.prototype.resolveName`. Мок `NetInfo.fetch` задаётся в `beforeEach`, потому что `restoreAllMocks` его сбрасывает;
  - `contactsAndPins.test.tsx` — `sortChats` (группы и время), возврат откреплённого чата на место, подъём при новом сообщении, откат при неудачной записи, позднее сообщение, `setChatPinned` (порядок, ошибка SQLite, новый чат ниже закреплённых, восстановление после перезапуска), `saveContact` (переименование только личного чата, регистр адреса, пустой ник, ошибка SQLite), `deleteContact` (чат остаётся с адресом, группа не меняется, ошибка SQLite), ник в `createChat`, поиск по нику, меню на обеих платформах, `GroupMembersSheet`, `ContactList` (правка, отмена, пустой ник, ошибка, двойное нажатие, подтверждение удаления);
  - «ENS names» в `AddContactScreen.test.tsx` — подтверждение адреса, отказ, закрытие окна на Android, уход с экрана во время поиска; «reads the pinned flag…» и «saves a contact…» в `DatabaseService.test.ts`; 📌 в шапке и ник автора в `chatFeaturesUI.test.tsx`.
- **Реакции, геолокация, группы:**
  - `reactionsAndLocation.test.ts` — объект реакций, проверки `HybridReactionCodec`, формат `[LOCATION]`, ссылки на карты, запрос разрешений на обеих платформах;
  - `XMTPGroups.test.ts` — создание групп, данные группы, отправка в группу, тип контента реакций, приём с учётом групп, неизвестные топики, стрим `'all'` и догон по группам, очистка названий;
  - `MessengerGroupsReactions.test.ts` — ошибки `createGroup` и повторное использование чата, отправка в группу без mesh, очередь повторов для групп, приём/создание/обновление группы и запасной вариант «Группа», отправка реакций (переключение, двойное нажатие, офлайн, Saved Messages, построение ссылки), приём реакций только в своём чате, поиск в SQLite;
  - `chatFeaturesUI.test.tsx` — ряд реакций в меню долгого нажатия, кружки реакций, отправка геолокации на iOS и Android, отказ в разрешении, карточка геолокации и ссылка на карты, заголовок группы и список участников, подписи авторов, строка группы и кнопка в списке чатов, склонение «участников», `CreateGroupScreen`;
  - блок «reactions and group chats» в `DatabaseService.test.ts`.

## Заметки о репозитории

- `yay/` — неотслеживаемая копия AUR-хелпера, к приложению отношения не имеет; её можно игнорировать.
- `.agents/skills/` содержит сторонние наборы инструкций (Callstack `agent-skills`, версии зафиксированы в `skills-lock.json`), например `react-navigation`, `react-native-best-practices` и `upgrading-react-native`; в них есть полезные материалы по соответствующим темам.
- `AGENTS.md` — ещё один сторонний файл с описанием проекта. Он частично устарел: написан до появления `src/`, Expo Modules, XMTP и mesh. При расхождениях ориентируйтесь на `ARCHITECTURE.md`.
- `README` — стандартный шаблон React Native. Источником истины служат `package.json` и конфигурационные файлы.
