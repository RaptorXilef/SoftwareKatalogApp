import DOMPurify from 'dompurify';

const HTML_ESCAPE_MAP: Readonly<Record<string, string>> = Object.freeze({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  "'": '&#39;',
  '"': '&quot;',
});

export function escapeHTML(str: unknown): string {
  if (str == null) return '';
  const text = typeof str === 'string' ? str : String(str);
  return text.replace(/[&<>'"]/g, (tag) => HTML_ESCAPE_MAP[tag] ?? tag);
}

export function sanitizeRichHtml(html: string | null | undefined): string {
  if (!html) return '';
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ['b', 'strong', 'i', 'em', 'u', 'br', 'p', 'ul', 'ol', 'li', 'a', 'div', 'span'],
    ALLOWED_ATTR: ['href'],
    ALLOW_DATA_ATTR: false,
  });
}

export function toMediaUrl(absPath: string | null | undefined): string {
  if (!absPath) return '';
  return `catalog-media://local/?path=${encodeURIComponent(absPath)}`;
}

export function sanitizeChangelogHtml(html: string | null | undefined): string {
  if (!html) return '';
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: [
      'h3',
      'h4',
      'p',
      'br',
      'b',
      'strong',
      'i',
      'em',
      'code',
      'pre',
      'ul',
      'ol',
      'li',
      'blockquote',
      'a',
      'hr',
    ],
    ALLOWED_ATTR: ['href'],
    ALLOW_DATA_ATTR: false,
  });
}
