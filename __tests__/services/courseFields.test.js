// Fix 5: fields are read from where Stud.IP actually puts them.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as api from '../../services/api';
import { fetchCourses, fetchCourseFiles, fetchCourseAnnouncements } from '../../services/courses';
import { setCache } from '../../services/cache';

// Non-empty so fetchSemesters serves it from cache without a request, but undatable
// and not current, so pickCurrentSemester() returns null and no course is filtered.
const NO_FILTER_SEMESTERS = [{ id: 'sem-test', title: '', start: null, end: null, isCurrent: false }];

const COURSE_ID = '188ff2b774debf1686e0b6977d67d018';

// One file-ref in the exact shape of the real /courses/{id}/file-refs response (names removed).
function fileRef(overrides = {}) {
  return {
    type: 'file-refs',
    id: 'c88a5edf2ace56dddf4e9602b2f919cf',
    attributes: {
      name: '01_Datavis_2026_Intro.pdf',
      filesize: 179628489,
      'mime-type': 'application/pdf',
      'is-downloadable': true,
      ...overrides.attributes,
    },
    links: { self: '/jsonapi.php/v1/file-refs/c88a5edf2ace56dddf4e9602b2f919cf' },
    meta: { 'download-url': '/sendfile.php?type=0&file_id=c88a5edf2ace56dddf4e9602b2f919cf&file_name=01_Datavis_2026_Intro.pdf', ...overrides.meta },
    ...(overrides.id ? { id: overrides.id } : {}),
  };
}

function clientReturning(list) {
  return { async get() { return { data: { meta: { page: { total: list.length } }, data: list } }; } };
}

beforeEach(async () => {
  await AsyncStorage.clear();
  await setCache('semesters', NO_FILTER_SEMESTERS);
});
afterEach(() => jest.restoreAllMocks());

describe('fetchCourseFiles', () => {
  it('reads filesize and builds a full download link from meta.download-url', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue(clientReturning([fileRef()]));
    const { data } = await fetchCourseFiles(COURSE_ID);
    expect(data[0]).toEqual({
      id: 'c88a5edf2ace56dddf4e9602b2f919cf',
      name: '01_Datavis_2026_Intro.pdf',
      size: 179628489,
      mimeType: 'application/pdf',
      downloadUrl: 'https://studip.hochschule-trier.de/sendfile.php?type=0&file_id=c88a5edf2ace56dddf4e9602b2f919cf&file_name=01_Datavis_2026_Intro.pdf',
    });
  });

  it('gives no link for files Stud.IP marks as not downloadable', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue(clientReturning([fileRef({ attributes: { 'is-downloadable': false } })]));
    const { data } = await fetchCourseFiles(COURSE_ID);
    expect(data[0].downloadUrl).toBeNull();
  });

  it.each([
    ['another site', 'https://evil.example/steal'],
    ['a look-alike host', 'https://studip.hochschule-trier.de.evil.example/x'],
    ['a login trick', 'https://studip.hochschule-trier.de@evil.example/x'],
    ['plain http', 'http://studip.hochschule-trier.de/sendfile.php'],
    ['a javascript: link', 'javascript:alert(1)'],
    ['a relative path without a leading slash', 'sendfile.php?x=1'],
    ['a missing value', undefined],
  ])('refuses %s as download link', async (_label, url) => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue(clientReturning([fileRef({ meta: { 'download-url': url } })]));
    const { data } = await fetchCourseFiles(COURSE_ID);
    expect(data[0].downloadUrl).toBeNull();
  });

  it('keeps an absolute link that already points at Stud.IP', async () => {
    const url = 'https://studip.hochschule-trier.de/sendfile.php?file_id=x';
    jest.spyOn(api, 'getApiClient').mockResolvedValue(clientReturning([fileRef({ meta: { 'download-url': url } })]));
    const { data } = await fetchCourseFiles(COURSE_ID);
    expect(data[0].downloadUrl).toBe(url);
  });

  it('cleans up bad names and sizes, and drops files without a usable id', async () => {
    const list = [
      fileRef({ attributes: { name: '   ', filesize: 'lots' } }),
      fileRef({ id: '../evil' }),
    ];
    jest.spyOn(api, 'getApiClient').mockResolvedValue(clientReturning(list));
    const { data } = await fetchCourseFiles(COURSE_ID);
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({ name: 'File', size: 0 });
  });
});

describe('fetchCourseAnnouncements', () => {
  const news = (id, attributes) => ({ type: 'news', id, attributes });

  it('reads Stud.IP news fields (title/content/publication-start) and sorts newest first', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue(clientReturning([
      news('n1', { title: 'Old', content: '<p>Body 1</p>', 'publication-start': '2026-10-01T09:00:00+02:00', mkdate: '2026-09-30T09:00:00+02:00' }),
      news('n2', { title: 'New', content: 'Body 2', 'publication-start': '2026-10-15T09:00:00+02:00' }),
    ]));
    const { data } = await fetchCourseAnnouncements(COURSE_ID);
    expect(data.map((n) => n.title)).toEqual(['New', 'Old']);
    expect(data[1]).toEqual({ id: 'n1', title: 'Old', body: '<p>Body 1</p>', date: '2026-10-01T09:00:00+02:00' });
  });

  it('still understands the old field names', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue(clientReturning([news('n1', { topic: 'Topic', body: 'Old body', date: 1790000000 })]));
    const { data } = await fetchCourseAnnouncements(COURSE_ID);
    expect(data[0]).toMatchObject({ title: 'Topic', body: 'Old body', date: 1790000000 });
  });

  it('falls back to "Announcement" for an empty title', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue(clientReturning([news('n1', { title: '  ' })]));
    const { data } = await fetchCourseAnnouncements(COURSE_ID);
    expect(data[0].title).toBe('Announcement');
  });
});

describe('mapCourse via fetchCourses', () => {
  function membershipsWith(attributes) {
    return {
      meta: { page: { total: 1 } },
      data: [{ type: 'course-memberships', id: 'm1', relationships: { course: { data: { type: 'courses', id: COURSE_ID } } } }],
      included: [{ type: 'courses', id: COURSE_ID, attributes }],
    };
  }

  it('uses the course number when the title is empty, and trims text', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue({ async get() { return { data: membershipsWith({ title: '  ', 'course-number': ' FUSTAENT ', description: '  Text  ' }) }; } });
    const { data } = await fetchCourses('u1', true);
    expect(data[0]).toMatchObject({ title: 'FUSTAENT', courseNumber: 'FUSTAENT', description: 'Text', lecturerName: '' });
  });

  it('handles null fields like the real data has them', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue({ async get() { return { data: membershipsWith({ title: 'Datenvisualisierung', 'course-number': null, description: null }) }; } });
    const { data } = await fetchCourses('u1', true);
    expect(data[0]).toMatchObject({ title: 'Datenvisualisierung', courseNumber: '', description: '' });
  });

  it('falls back to "Untitled Course" when there is nothing to show', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue({ async get() { return { data: membershipsWith({}) }; } });
    const { data } = await fetchCourses('u1', true);
    expect(data[0].title).toBe('Untitled Course');
  });
});
