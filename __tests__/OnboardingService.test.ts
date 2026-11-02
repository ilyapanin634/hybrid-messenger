import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  isOnboardingDone,
  markOnboardingDone,
  resetOnboarding,
} from '../src/services/OnboardingService';
import { __resetStore } from '../__mocks__/async-storage';

const storage = AsyncStorage as jest.Mocked<typeof AsyncStorage>;

beforeEach(() => {
  __resetStore();
  jest.clearAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it('is not done on a fresh install', async () => {
  expect(await isOnboardingDone()).toBe(false);
});

it('remembers that the welcome screen was shown, and can forget it', async () => {
  await markOnboardingDone();
  expect(await isOnboardingDone()).toBe(true);

  await resetOnboarding();
  expect(await isOnboardingDone()).toBe(false);
});

it('shows the welcome screen again if the flag cannot be read', async () => {
  storage.getItem.mockRejectedValueOnce(new Error('storage down'));
  expect(await isOnboardingDone()).toBe(false);
});

it('does not throw when the flag cannot be saved or cleared', async () => {
  storage.setItem.mockRejectedValueOnce(new Error('disk full'));
  storage.removeItem.mockRejectedValueOnce(new Error('disk full'));

  await expect(markOnboardingDone()).resolves.toBeUndefined();
  await expect(resetOnboarding()).resolves.toBeUndefined();
});

it('stores nothing but the flag', async () => {
  await markOnboardingDone();
  expect(storage.setItem).toHaveBeenCalledTimes(1);
  expect(storage.setItem).toHaveBeenCalledWith('onboarding:done', '1');
});
