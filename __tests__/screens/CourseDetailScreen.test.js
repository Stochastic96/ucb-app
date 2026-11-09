// Fix 8: the course detail screen shows real dates, clean text and only safe, working file links.
import React from 'react';
import { render, fireEvent, waitFor } from '@testing-library/react-native';
import { Provider as PaperProvider } from 'react-native-paper';
import { ThemeProvider } from '../../theme/ThemeProvider';
import CourseDetailScreen from '../../screens/courses/CourseDetailScreen';
import * as courses from '../../services/courses';
import * as linking from '../../services/linking';

const DOWNLOAD = 'https://studip.hochschule-trier.de/sendfile.php?type=0&file_id=f1&file_name=Intro.pdf';

function mockCourse({ description, files = [], announcements = [] }) {
  jest.spyOn(courses, 'fetchCourseDetail').mockResolvedValue({ data: { id: 'c1', attributes: { description } } });
  jest.spyOn(courses, 'fetchCourseFiles').mockResolvedValue({ data: files });
  jest.spyOn(courses, 'fetchCourseAnnouncements').mockResolvedValue({ data: announcements });
}

const renderScreen = () =>
  render(
    <PaperProvider>
      <ThemeProvider>
        <CourseDetailScreen route={{ params: { courseId: 'c1' } }} />
      </ThemeProvider>
    </PaperProvider>
  );

afterEach(() => jest.restoreAllMocks());

describe('Info tab', () => {
  it('shows the description as plain text, without Markdown markers', async () => {
    mockCourse({ description: '### Zielgruppe ###\r\nF\u00fcr Studierende.' });
    const { findByText, queryByText } = renderScreen();
    expect(await findByText('Zielgruppe\nFür Studierende.')).toBeTruthy();
    expect(queryByText(/###/)).toBeNull();
  });

  it('shows the placeholder when there is no description (null in the real data)', async () => {
    mockCourse({ description: null });
    const { findByText } = renderScreen();
    expect(await findByText('No description available.')).toBeTruthy();
  });
});

describe('Announcements tab', () => {
  it('shows ISO dates correctly instead of 1 Jan 1970', async () => {
    mockCourse({ announcements: [{ id: 'n1', title: 'Hello', body: '<p>Welcome &amp; enjoy</p>', date: '2026-10-12T09:58:11+02:00' }] });
    const { findByText, getByText, queryByText } = renderScreen();
    fireEvent.press(await findByText('Announcements'));
    expect(getByText('12 Oct 2026')).toBeTruthy();
    expect(queryByText(/1970/)).toBeNull();
    expect(getByText('Welcome & enjoy')).toBeTruthy();
  });

  it('still understands unix timestamps', async () => {
    mockCourse({ announcements: [{ id: 'n1', title: 'Old', body: '', date: 1790000000 }] });
    const { findByText, getByText } = renderScreen();
    fireEvent.press(await findByText('Announcements'));
    expect(getByText('21 Sept 2026')).toBeTruthy();
  });
});

describe('Files tab', () => {
  it('opens downloadable files through openExternalUrl', async () => {
    const open = jest.spyOn(linking, 'openExternalUrl').mockImplementation(() => {});
    mockCourse({ files: [{ id: 'f1', name: 'Intro.pdf', size: 162874, downloadUrl: DOWNLOAD }] });
    const { findByText, getByText } = renderScreen();
    fireEvent.press(await findByText('Files'));
    fireEvent.press(getByText('Intro.pdf'));
    expect(open).toHaveBeenCalledWith(DOWNLOAD);
    expect(getByText('159.1 KB')).toBeTruthy();
  });

  it('a file without a link is disabled and does nothing when pressed', async () => {
    const open = jest.spyOn(linking, 'openExternalUrl').mockImplementation(() => {});
    mockCourse({ files: [{ id: 'f2', name: 'Locked.pdf', size: 0, downloadUrl: null }] });
    const { findByText, getByText, getByLabelText } = renderScreen();
    fireEvent.press(await findByText('Files'));
    fireEvent.press(getByText('Locked.pdf'));
    expect(open).not.toHaveBeenCalled();
    expect(getByLabelText('Locked.pdf').props.accessibilityState).toMatchObject({ disabled: true });
  });
});

describe('robustness', () => {
  it('still renders when every request fails', async () => {
    jest.spyOn(courses, 'fetchCourseDetail').mockRejectedValue({ type: 'SERVER_DOWN' });
    jest.spyOn(courses, 'fetchCourseFiles').mockRejectedValue({ type: 'SERVER_DOWN' });
    jest.spyOn(courses, 'fetchCourseAnnouncements').mockRejectedValue({ type: 'SERVER_DOWN' });
    const { findByText } = renderScreen();
    await waitFor(async () => expect(await findByText('No description available.')).toBeTruthy());
  });
});
