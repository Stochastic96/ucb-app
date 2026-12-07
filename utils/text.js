// Stud.IP returns course descriptions and announcement bodies as a mix of HTML,
// Stud.IP markup and Markdown headings. React Native <Text> renders none of that, so
// it reached the screen as literal tags and &uuml; entities. toPlainText() flattens it
// to something a <Text> can show, decoding entities exactly once so escaped markup
// stays visible as text rather than becoming live markup.

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß',
  euro: '€', ndash: '–', mdash: '—', hellip: '…',
};

function fromCodePoint(code) {
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
}

export function toPlainText(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\r\n?/g, '\n')
    // HTML comments, including the <!--HTML--> marker Stud.IP puts in front of
    // formatted content.
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    // Only strip things that look like tags: a bare "Gruppen < 30 und > 10" in a
    // course description must not have its middle deleted.
    .replace(/<\/?[a-zA-Z][^>]*>/g, '')
    .replace(/^[ \t]*#{1,6}[ \t]*(.*?)[ \t]*#*[ \t]*$/gm, '$1')
    .replace(/&#(\d+);/g, (_, digits) => fromCodePoint(Number(digits)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => fromCodePoint(parseInt(hex, 16)))
    .replace(/&([a-z]+);/gi, (entity, name) => NAMED_ENTITIES[name] ?? entity)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
