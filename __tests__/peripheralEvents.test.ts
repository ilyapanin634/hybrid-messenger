// Тестируем настоящую обёртку (суффикс '.ts' обходит мок из moduleNameMapper).
type Listener = (event: Record<string, unknown>) => void;

const load = () => {
  const listeners: Listener[] = [];
  const remove = jest.fn();
  let wrapper!: typeof import('../src/services/ble/peripheralEvents');
  jest.isolateModules(() => {
    jest.doMock('react-native', () => ({
      NativeModules: { ReactNativeMultiBlePeripheral: {} },
      NativeEventEmitter: class {
        addListener(name: string, listener: Listener) {
          expect(name).toBe('onWrite');
          listeners.push(listener);
          return { remove };
        }
      },
    }));
    wrapper = require('../src/services/ble/peripheralEvents.ts');
  });
  const emit = (event: Record<string, unknown>) =>
    listeners.forEach(listener => listener(event));
  return { wrapper, emit, remove };
};

it('handles Android events (string id, short field names)', () => {
  const { wrapper, emit } = load();
  const received = jest.fn();
  wrapper.subscribeToWrites(received);

  emit({
    id: '0',
    device: 'AA:BB',
    service: 'SVC',
    characteristic: '5220934F-26CD-4F71-B23B-094CDDBAE966',
    offset: 0,
    value: 'AQID',
  });

  expect(received).toHaveBeenCalledWith({
    characteristicUuid: '5220934f-26cd-4f71-b23b-094cddbae966',
    value: 'AQID',
    device: 'AA:BB',
  });
});

it('handles iOS events (UUID field names)', () => {
  const { wrapper, emit } = load();
  const received = jest.fn();
  wrapper.subscribeToWrites(received);

  emit({ id: 0, serviceUUID: 'SVC', characteristicUUID: 'ABC', value: 'AQID' });

  expect(received).toHaveBeenCalledWith({
    characteristicUuid: 'abc',
    value: 'AQID',
  });
});

it('ignores events without a value and unsubscribes cleanly', () => {
  const { wrapper, emit, remove } = load();
  const received = jest.fn();
  const unsubscribe = wrapper.subscribeToWrites(received);

  emit({ characteristic: 'abc', value: null });
  unsubscribe();

  expect(received).not.toHaveBeenCalled();
  expect(remove).toHaveBeenCalled();
});
