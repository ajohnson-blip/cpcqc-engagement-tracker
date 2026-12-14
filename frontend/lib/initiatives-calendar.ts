/**
 * CPCQC Initiatives Calendar 2027, for the hospital portal's Calendar page.
 *
 * The image is the calendar CPCQC published; the dates below repeat it as
 * text, so the page reads on a phone and with a screen reader. When CPCQC
 * issues a new calendar, replace the image and these dates together.
 */

export interface CalendarGroup {
  key: string;
  label: string;
  /** YYYY-MM-DD */
  dates: string[];
  note?: string;
}

export const INITIATIVES_CALENDAR = {
  year: 2027,
  image: '/calendars/cpcqc-initiatives-calendar-2027.jpg',
  groups: [
    {
      key: 'onboarding',
      label: 'All-initiative onboarding meetings',
      dates: ['2027-01-07', '2027-01-14'],
    },
    {
      key: 'meetings',
      label: 'Monthly initiative meetings',
      note: '12–1 pm',
      dates: [
        '2027-02-11',
        '2027-03-11',
        '2027-04-08',
        '2027-05-13',
        '2027-06-10',
        '2027-07-08',
        '2027-08-12',
        '2027-09-09',
        '2027-10-14',
        '2027-11-04',
        '2027-12-09',
      ],
    },
    {
      key: 'data',
      label: 'Data deadlines',
      note: 'Each is for the month before: January data is due Feb 19.',
      dates: [
        '2027-02-19',
        '2027-03-19',
        '2027-04-16',
        '2027-05-21',
        '2027-06-18',
        '2027-07-16',
        '2027-08-20',
        '2027-09-17',
        '2027-10-15',
        '2027-11-19',
        '2027-12-17',
      ],
    },
    {
      key: 'hra',
      label: 'Hospital Readiness Assessments due',
      dates: ['2027-02-15', '2027-12-01'],
    },
    { key: 'forum', label: 'CPCQC Forum', dates: ['2027-04-26', '2027-04-27'] },
  ] satisfies CalendarGroup[],
  /** December 2026 data, due in January 2027 for the 2026 cohorts. */
  december2026: [
    { label: 'SPARK', date: '2027-01-07' },
    { label: 'NEST', date: '2027-01-08' },
    { label: 'SOAR', date: '2027-01-15' },
    { label: 'Turning the Tide', date: '2027-01-22' },
  ],
};
