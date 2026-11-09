// Fix 6: a course keeps its colour, whatever order Stud.IP lists it in.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as api from '../../services/api';
import { assignCourseColors, fetchCourses } from '../../services/courses';
import { setCache } from '../../services/cache';
import { COURSE_COLORS } from '../../constants/colors';

// Non-empty so fetchSemesters serves it from cache without a request, but undatable
// and not current, so pickCurrentSemester() returns null and no course is filtered.
const NO_FILTER_SEMESTERS = [{ id: 'sem-test', title: '', start: null, end: null, isCurrent: false }];

// The six current-semester course ids from the real memberships response.
const REAL_IDS = [
  '09e83171bb7e06e4a1c2aa0167c955e2',
  '188ff2b774debf1686e0b6977d67d018',
  '368e2b38181e0dabd67d2434bc39670f',
  '784b67bf43fd6f19ca7a77054dd1ca31',
  'b217af36ee46038b8e4d6995142b04de',
  'f03f838cea3bebce13875fd5f6e624df',
];
const courses = (ids) => ids.map((id) => ({ id, title: id }));
const colorMap = (list) => Object.fromEntries(list.map((c) => [c.id, c.color]));

describe('assignCourseColors', () => {
  it('gives the same colours no matter the order', () => {
    const forward = colorMap(assignCourseColors(courses(REAL_IDS)));
    const backward = colorMap(assignCourseColors(courses([...REAL_IDS].reverse())));
    expect(backward).toEqual(forward);
  });

  it('gives every course a different colour (up to 12 courses)', () => {
    const twelve = Array.from({ length: 12 }, (_, i) => `course${i}`);
    const colours = assignCourseColors(courses(twelve)).map((c) => c.color);
    expect(new Set(colours).size).toBe(12);
  });

  it('only uses colours from COURSE_COLORS, even with more than 12 courses', () => {
    const many = Array.from({ length: 20 }, (_, i) => `course${i}`);
    assignCourseColors(courses(many)).forEach((c) => expect(COURSE_COLORS).toContain(c.color));
  });

  it('keeps existing colours when a new course is added (real ids)', () => {
    const before = colorMap(assignCourseColors(courses(REAL_IDS.slice(0, 5))));
    const after = colorMap(assignCourseColors(courses(REAL_IDS)));
    REAL_IDS.slice(0, 5).forEach((id) => expect(after[id]).toBe(before[id]));
  });

  it('does not change the input objects', () => {
    const input = courses(['a1']);
    assignCourseColors(input);
    expect(input[0].color).toBeUndefined();
  });
});

describe('fetchCourses', () => {
  function membershipsFor(ids) {
    return {
      meta: { page: { total: ids.length } },
      data: ids.map((id) => ({ type: 'course-memberships', id: `m-${id}`, relationships: { course: { data: { type: 'courses', id } } } })),
      included: ids.map((id) => ({ type: 'courses', id, attributes: { title: id } })),
    };
  }

  beforeEach(async () => {
    await AsyncStorage.clear();
    await setCache('semesters', NO_FILTER_SEMESTERS);
  });
  afterEach(() => jest.restoreAllMocks());

  it('a course keeps its colour when Stud.IP changes the order (the original bug)', async () => {
    jest.spyOn(api, 'getApiClient').mockResolvedValue({ async get() { return { data: membershipsFor(REAL_IDS) }; } });
    const first = colorMap((await fetchCourses('u1', true)).data);

    jest.spyOn(api, 'getApiClient').mockResolvedValue({ async get() { return { data: membershipsFor([...REAL_IDS].reverse()) }; } });
    const second = colorMap((await fetchCourses('u1', true)).data);

    expect(second).toEqual(first);
    expect(new Set(Object.values(first)).size).toBe(REAL_IDS.length);
  });
});
