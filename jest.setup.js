// Global Jest setup for the UCB Navigator test suite.
//
// jest-expo handles most of the React Native / Expo module surface. We add the
// official AsyncStorage mock (an in-memory store) and silence the noisy logger
// console output so test runs stay readable.

import mockAsyncStorage from '@react-native-async-storage/async-storage/jest/async-storage-mock';

jest.mock('@react-native-async-storage/async-storage', () => mockAsyncStorage);

// The Stud.IP cache is encrypted with a key kept in expo-secure-store and nonces from
// expo-crypto (services/cache.js). Give every suite an in-memory secure store and real
// random bytes; a suite that mocks expo-secure-store itself still wins.
jest.mock('expo-secure-store', () => {
  const store = new Map();
  return {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'WHEN_UNLOCKED_THIS_DEVICE_ONLY',
    getItemAsync: jest.fn(async (key) => (store.has(key) ? store.get(key) : null)),
    setItemAsync: jest.fn(async (key, value) => { store.set(key, value); }),
    deleteItemAsync: jest.fn(async (key) => { store.delete(key); }),
    __store: store,
  };
});
jest.mock('expo-crypto', () => ({
  getRandomBytes: (n) => new Uint8Array(require('crypto').randomBytes(n)),
}));

// @expo/vector-icons is provided by the Expo bundler at runtime and isn't a
// resolvable node_modules package under Jest. Stand it in with simple Text-based
// icons so components that render Ionicons et al. can be tested.
jest.mock(
  '@expo/vector-icons',
  () => {
    const React = require('react');
    const { Text } = require('react-native');
    const makeIcon = () => (props) =>
      React.createElement(Text, { ...props, accessibilityLabel: props.name }, props.name);
    return new Proxy({}, { get: () => makeIcon() });
  },
  { virtual: true }
);

// services/logger.js writes to console on every call. Keep test output clean
// while still allowing assertions on console if a test opts in.
jest.spyOn(console, 'log').mockImplementation(() => {});
jest.spyOn(console, 'debug').mockImplementation(() => {});
jest.spyOn(console, 'warn').mockImplementation(() => {});
jest.spyOn(console, 'error').mockImplementation(() => {});
