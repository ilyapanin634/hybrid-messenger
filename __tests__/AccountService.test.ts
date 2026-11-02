import * as Keychain from 'react-native-keychain';
import * as MediaService from '../src/services/MediaService';
import * as OnboardingService from '../src/services/OnboardingService';
import * as XMTPService from '../src/services/XMTPService';
import * as MessengerService from '../src/MessengerService';
import { DatabaseService } from '../src/services/DatabaseService';
import {
  getSeedPhrase,
  getWalletAddress,
  signOut,
} from '../src/services/AccountService';
import { useChatStore } from '../src/store/useChatStore';

jest.mock('../src/MessengerService', () => ({
  startServices: jest.fn(),
  stopServices: jest.fn(async () => {}),
}));
jest.mock('../src/services/XMTPService', () => ({
  resetXMTP: jest.fn(async () => {}),
  clearXMTPKey: jest.fn(async () => true),
}));

const keychain = Keychain as typeof Keychain & { __resetStore: () => void };
const calls: string[] = [];
const track = (name: string, spy: jest.SpyInstance | jest.Mock) =>
  spy.mockImplementation(async () => {
    calls.push(name);
  });

beforeAll(() => new Promise(resolve => setImmediate(resolve)));

beforeEach(() => {
  calls.length = 0;
  keychain.__resetStore();
  jest.clearAllMocks();
  track('stopServices', MessengerService.stopServices as jest.Mock);
  track('resetXMTP', XMTPService.resetXMTP as jest.Mock);
  track('clearXMTPKey', XMTPService.clearXMTPKey as jest.Mock);
  track('dbReset', jest.spyOn(DatabaseService, 'reset'));
  track('clearMedia', jest.spyOn(MediaService, 'clearAllMedia'));
  track('resetOnboarding', jest.spyOn(OnboardingService, 'resetOnboarding'));
  jest.spyOn(DatabaseService, 'init').mockResolvedValue();
  jest.spyOn(DatabaseService, 'getAllChats').mockResolvedValue([]);
  useChatStore.setState({
    chats: [{ id: 'c1', name: 'A', lastMessage: 'x', unreadCount: 2 }],
    messages: {
      c1: [{ id: 'm', text: 'secret', senderId: 'me', timestamp: 1 }],
    },
    currentChatId: 'c1',
    hiddenRead: true,
  });
});

afterEach(() => jest.restoreAllMocks());

it('exposes the wallet address and its recovery phrase', async () => {
  const address = await getWalletAddress();

  expect(address).toMatch(/^0x[0-9a-fA-F]{40}$/);
  expect((await getSeedPhrase())?.split(' ')).toHaveLength(12);
});

describe('signOut', () => {
  it('deletes the keys, database and files, then restarts the services', async () => {
    const before = await getWalletAddress();

    await signOut();

    expect(calls).toEqual([
      'stopServices',
      'resetXMTP',
      'clearXMTPKey',
      'dbReset',
      'clearMedia',
      'resetOnboarding',
    ]);
    expect(await getSeedPhrase()).toBeNull();
    expect(Keychain.resetGenericPassword).toHaveBeenCalledWith({
      service: 'com.hybridmessenger.wallet',
    });
    expect(MessengerService.startServices).toHaveBeenCalledTimes(1);
    // The next identity is a different one.
    expect(await getWalletAddress()).not.toBe(before);
  });

  it('empties the store and turns hidden mode off', async () => {
    await signOut();

    const state = useChatStore.getState();
    expect(state.chats).toEqual([]);
    expect(state.messages).toEqual({});
    expect(state.currentChatId).toBeNull();
    expect(state.hiddenRead).toBe(false);
  });

  it('still wipes everything when one step fails, then reports it', async () => {
    (XMTPService.resetXMTP as jest.Mock).mockRejectedValue(
      new Error('/secret/path unreadable'),
    );
    await getWalletAddress();

    const attempt = signOut();

    await expect(attempt).rejects.toThrow('Sign-out did not finish cleanly');
    await attempt.catch(error =>
      expect(String(error.message)).not.toContain('secret'),
    );
    expect(calls).toEqual(
      expect.arrayContaining(['clearXMTPKey', 'dbReset', 'clearMedia']),
    );
    expect(await getSeedPhrase()).toBeNull();
    expect(useChatStore.getState().chats).toEqual([]);
    expect(MessengerService.startServices).toHaveBeenCalled();
  });
});
