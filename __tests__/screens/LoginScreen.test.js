import React from 'react';
import { Alert } from 'react-native';
import { render, fireEvent, waitFor } from '@testing-library/react-native';
import { Provider as PaperProvider } from 'react-native-paper';
import { ThemeProvider } from '../../theme/ThemeProvider';
import useStore from '../../store/useStore';

jest.mock('@react-navigation/native', () => ({ useNavigation: () => ({ navigate: jest.fn() }) }));
jest.mock('../../services/bootstrap', () => ({ bootstrapSessionData: jest.fn(() => Promise.resolve()) }));
jest.mock('../../services/auth', () => ({ saveCredentials: jest.fn(() => Promise.resolve()) }));
jest.mock('../../services/cache', () => ({ clearAllCache: jest.fn(() => Promise.resolve()) }));
jest.mock('expo-haptics', () => ({
  notificationAsync: jest.fn(() => Promise.resolve()),
  NotificationFeedbackType: { Success: 'success' },
}));

const LoginScreen = require('../../screens/LoginScreen').default;

const renderScreen = () =>
  render(
    <PaperProvider>
      <ThemeProvider>
        <LoginScreen />
      </ThemeProvider>
    </PaperProvider>
  );

const jsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (name) => (name.toLowerCase() === 'content-type' ? 'application/vnd.api+json' : null) },
  json: () => Promise.resolve(body),
  text: () => Promise.resolve(JSON.stringify(body)),
});

const submit = (screen) => {
  fireEvent.changeText(screen.getByLabelText('Username'), 'student');
  fireEvent.changeText(screen.getByLabelText('Password'), 'secret');
  fireEvent.press(screen.getByText('Login'));
};

describe('LoginScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    useStore.setState({ isLoggedIn: false, user: null, userId: null });
  });

  afterEach(() => {
    delete global.fetch;
  });

  it('logs in when Stud.IP accepts the credentials', async () => {
    global.fetch = jest.fn(() =>
      Promise.resolve(
        jsonResponse(200, {
          data: { type: 'users', id: 'abc123', attributes: { username: 'student', 'formatted-name': 'A Student' } },
        })
      )
    );

    const screen = renderScreen();
    submit(screen);

    await waitFor(() => expect(useStore.getState().isLoggedIn).toBe(true));
    expect(global.fetch.mock.calls[0][1].credentials).toBe('omit');
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it('shows the wrong-password message on 401', async () => {
    global.fetch = jest.fn(() => Promise.resolve(jsonResponse(401, null)));

    const screen = renderScreen();
    submit(screen);

    await waitFor(() => expect(Alert.alert).toHaveBeenCalled());
    expect(Alert.alert.mock.calls[0][1]).not.toMatch(/Something went wrong/);
    expect(useStore.getState().isLoggedIn).toBe(false);
  });
});
