// Fix 8: Stud.IP text is shown as clean plain text.
import { toPlainText } from '../../utils/text';

describe('toPlainText', () => {
  it('turns the real course description (Markdown headings, Windows line breaks) into clean text', () => {
    const real = '### Zielgruppe  ###\r\nDieser Kurs ist f\u00fcr Studierende vorgesehen.\r\n\r\n### Anmeldung ###\r\nAnmeldung ab Montag.';
    expect(toPlainText(real)).toBe('Zielgruppe\nDieser Kurs ist für Studierende vorgesehen.\n\nAnmeldung\nAnmeldung ab Montag.');
  });

  it('removes HTML tags and keeps paragraph breaks', () => {
    expect(toPlainText('<p>First</p><p>Second<br/>line</p>')).toBe('First\nSecond\nline');
  });

  it('decodes named, decimal and hex entities', () => {
    expect(toPlainText('Pr&uuml;fung &amp; &Uuml;bung &ndash; 5&euro; &#8364; &#x20AC;')).toBe('Prüfung & Übung – 5€ € €');
  });

  it('decodes only once, so escaped markup stays visible as text', () => {
    expect(toPlainText('&amp;lt;b&amp;gt;')).toBe('&lt;b&gt;');
    expect(toPlainText('&lt;script&gt;')).toBe('<script>');
  });

  it('leaves unknown entities and broken numbers alone or drops them safely', () => {
    expect(toPlainText('&unknown; &#0; &#99999999;')).toBe('&unknown;');
  });

  it('collapses runs of blank lines', () => {
    expect(toPlainText('a\n\n\n\n\nb')).toBe('a\n\nb');
  });

  it.each([null, undefined, 42, {}])('returns an empty string for %p', (value) => {
    expect(toPlainText(value)).toBe('');
  });
});
