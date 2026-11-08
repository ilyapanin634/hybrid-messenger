// Замена react-native-background-actions (нативный foreground service).
let running = false;

const BackgroundService = {
  start: jest.fn(async () => {
    running = true;
  }),
  stop: jest.fn(async () => {
    running = false;
  }),
  isRunning: jest.fn(() => running),
};

export const __resetBackgroundService = (): void => {
  running = false;
};

export default BackgroundService;
