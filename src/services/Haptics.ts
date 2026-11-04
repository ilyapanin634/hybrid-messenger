import { trigger } from 'react-native-haptic-feedback';

// Лёгкий отклик в руку: отправка сообщения, долгое нажатие на пузырь.
// Учитывает системную настройку (если тактильный отклик выключен — без
// вибрации), а на телефонах без haptic-движка заменяется короткой вибрацией.
// Никогда не бросает: отклик не должен ломать действие, к которому он идёт.
export const hapticLight = (): void => {
  try {
    trigger('impactLight', {
      enableVibrateFallback: true,
      ignoreAndroidSystemSettings: false,
    });
  } catch {
    // На этом устройстве нет тактильного отклика.
  }
};
