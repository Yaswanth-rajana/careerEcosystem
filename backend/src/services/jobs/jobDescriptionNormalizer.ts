/**
 * PATHWAY.ECO — Job Description Normalizer & Sanitizer
 *
 * Provides comprehensive, safe normalization and sanitization for job descriptions
 * sourced from various ATS feeds (Greenhouse, Lever, etc.) or plain text.
 *
 * Capabilities:
 * 1. Single-pass entity decoding (no double-decoding).
 * 2. Strict allowlist-based HTML sanitization removing scripts, styles, iframes, and dangerous handlers.
 * 3. Safe URL protocol enforcement on hyperlinks (HTTP, HTTPS, mailto).
 * 4. Preservation of paragraphs, headings (h1-h6), bullet/numbered lists, and line breaks.
 * 5. Formatting of plain-text descriptions into clean semantic HTML structure.
 * 6. Clean conversion of HTML to plain text for NLP skill/taxonomy classification.
 */

const NAMED_ENTITIES: Record<string, string> = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&#x27;': "'",
  '&#x2F;': '/',
  '&#47;': '/',
  '&bull;': '•',
  '&middot;': '·',
  '&ndash;': '–',
  '&mdash;': '—',
  '&hellip;': '…',
  '&copy;': '©',
  '&reg;': '®',
  '&trade;': '™',
  '&euro;': '€',
  '&pound;': '£',
  '&yen;': '¥',
  '&cent;': '¢',
};

/**
 * Decodes HTML entities in a single pass to prevent double-decoding exploits.
 */
export function decodeHtmlEntities(text: string): string {
  if (!text) return '';
  return text.replace(/&(?:[a-zA-Z]+|#\d+|#[xX][0-9a-fA-F]+);/g, (match) => {
    if (NAMED_ENTITIES[match.toLowerCase()]) {
      return NAMED_ENTITIES[match.toLowerCase()];
    }
    if (NAMED_ENTITIES[match]) {
      return NAMED_ENTITIES[match];
    }
    // Numeric decimal: &#160;
    if (match.startsWith('&#') && !match.startsWith('&#x') && !match.startsWith('&#X')) {
      const code = parseInt(match.slice(2, -1), 10);
      if (code === 160) return ' '; // Non-breaking space normalized to space
      if (!isNaN(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
    }
    // Numeric hex: &#x20;
    if (match.toLowerCase().startsWith('&#x')) {
      const code = parseInt(match.slice(3, -1), 16);
      if (!isNaN(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
    }
    return match;
  });
}

/**
 * Checks whether content contains HTML markup.
 */
export function isHtmlContent(content: string): boolean {
  if (!content) return false;
  return /<(?:p|div|span|h[1-6]|ul|ol|li|br|strong|b|em|i|u|a|blockquote|hr)\b[^>]*>/i.test(content);
}

/**
 * Checks whether content is entirely entity-encoded HTML (e.g. Greenhouse &lt;div...&gt;).
 */
export function isEntityEncodedHtml(content: string): boolean {
  if (!content) return false;
  return (
    /&lt;(?:p|div|span|h[1-6]|ul|ol|li|br|strong|b|em|i|u|a|blockquote|hr)\b/i.test(content) &&
    !/<(?:p|div|span|h[1-6]|ul|ol|li|br|strong|b|em|i|u|a|blockquote|hr)\b/i.test(content)
  );
}

/**
 * Validates whether a URL protocol is strictly safe for hyperlinks.
 */
export function isSafeUrl(url: string): boolean {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return true; // Safe relative URL
  }
  return /^https?:\/\//i.test(trimmed) || /^mailto:/i.test(trimmed);
}

/**
 * Sanitizes HTML using an explicit allowlist of tags and attributes.
 * Strips all scripts, styles, iframes, objects, forms, and event handlers.
 */
export function sanitizeHtmlDescription(html: string): string {
  if (!html) return '';

  let sanitized = html;

  // 1. Remove comments
  sanitized = sanitized.replace(/<!--[\s\S]*?-->/g, '');

  // 2. Remove dangerous elements and their full contents
  const dangerousTags = [
    'script',
    'style',
    'iframe',
    'object',
    'embed',
    'form',
    'input',
    'button',
    'select',
    'textarea',
    'svg',
    'canvas',
    'noscript',
    'template',
    'head',
    'meta',
    'link',
    'applet',
    'frame',
    'frameset',
  ];
  for (const tag of dangerousTags) {
    const regex = new RegExp(`<${tag}[^>]*>[\\s\\S]*?<\\/${tag}>`, 'gi');
    sanitized = sanitized.replace(regex, '');
    const selfClosingRegex = new RegExp(`<${tag}[^>]*\\/?>`, 'gi');
    sanitized = sanitized.replace(selfClosingRegex, '');
  }

  // 3. Unwrap non-semantic wrappers (div, span) while preserving block structure
  sanitized = sanitized.replace(/<div[^>]*>([\s\S]*?)<\/div>/gi, (_match, inner) => {
    if (/<(?:p|ul|ol|h[1-6]|table|blockquote)\b/i.test(inner)) {
      return inner;
    }
    const trimmed = inner.trim();
    return trimmed ? `<p>${trimmed}</p>` : '';
  });
  sanitized = sanitized.replace(/<\/?div[^>]*>/gi, '');
  sanitized = sanitized.replace(/<\/?span[^>]*>/gi, '');

  // 4. Process tags against allowlist
  // Allowed tags: p, br, strong, b, em, i, u, ul, ol, li, h1, h2, h3, h4, h5, h6, a, blockquote, hr
  const allowedTags = new Set([
    'p',
    'br',
    'strong',
    'b',
    'em',
    'i',
    'u',
    'ul',
    'ol',
    'li',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'a',
    'blockquote',
    'hr',
  ]);

  // Replace each tag: strip unallowed tags and strip disallowed attributes from allowed tags
  sanitized = sanitized.replace(/<\/?([a-zA-Z0-9]+)(\s[^>]*)?\/?>/g, (match, tagNameRaw, attrsRaw) => {
    const tagName = tagNameRaw.toLowerCase();
    const isClosing = match.startsWith('</');

    if (!allowedTags.has(tagName)) {
      return ''; // Strip non-allowed tag entirely
    }

    if (isClosing) {
      if (tagName === 'br' || tagName === 'hr') return '';
      return `</${tagName}>`;
    }

    if (tagName === 'br') return '<br/>';
    if (tagName === 'hr') return '<hr/>';

    // On <a>, preserve only safe href and enforce secure target/rel
    if (tagName === 'a') {
      let href = '';
      if (attrsRaw) {
        const hrefMatch = attrsRaw.match(/\bhref=(?:"([^"]*)"|'([^']*)'|([^>\s]+))/i);
        const rawHref = hrefMatch ? (hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? '') : '';
        const decodedHref = decodeHtmlEntities(rawHref).trim();
        if (isSafeUrl(decodedHref)) {
          href = decodedHref;
        }
      }
      if (href) {
        // Escape quotes in href for safe attribute embedding
        const safeAttrHref = href.replace(/"/g, '&quot;');
        return `<a href="${safeAttrHref}" target="_blank" rel="noopener noreferrer">`;
      }
      return '<a>'; // Link without dangerous href
    }

    // For all other allowed tags: strip all attributes (style, class, id, on*, data-*, etc.)
    return `<${tagName}>`;
  });

  // 4. Clean up empty spans, divs, and empty paragraphs
  sanitized = sanitized
    .replace(/<span\s*><\/span>/gi, '')
    .replace(/<div\s*><\/div>/gi, '')
    .replace(/<p\s*><\/p>/gi, '')
    .replace(/(?:<br\s*\/?>\s*){3,}/gi, '<br/><br/>')
    .trim();

  return sanitized;
}

/**
 * Converts a plain-text job description into clean semantic HTML with
 * paragraphs, bold headings, bullet lists, and ordered lists.
 */
export function formatPlainTextToHtml(text: string): string {
  if (!text || !text.trim()) return '';

  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  const blocks = normalized.split(/\n\s*\n+/);
  const resultBlocks: string[] = [];

  for (const block of blocks) {
    const trimmedBlock = block.trim();
    if (!trimmedBlock) continue;

    const lines = trimmedBlock.split('\n').map((l) => l.trim()).filter((l) => l.length > 0);

    // Check if the block is a bullet list (all or most lines start with bullet markers)
    const isBulletList = lines.every((line) => /^[•\-\*–]\s+/.test(line));
    const isNumberedList = lines.every((line) => /^\d+[\.\)]\s+/.test(line));

    if (isBulletList) {
      const items = lines.map((l) => `<li>${escapeHtml(l.replace(/^[•\-\*–]\s+/, ''))}</li>`).join('');
      resultBlocks.push(`<ul>${items}</ul>`);
      continue;
    }

    if (isNumberedList) {
      const items = lines.map((l) => `<li>${escapeHtml(l.replace(/^\d+[\.\)]\s+/, ''))}</li>`).join('');
      resultBlocks.push(`<ol>${items}</ol>`);
      continue;
    }

    // Check if single short line is a section heading
    if (
      lines.length === 1 &&
      lines[0].length < 75 &&
      (lines[0].endsWith(':') ||
        /^(?:about (?:us|the team|the role|cred|meesho|inmobi|razorpay)|what is [^?]+(?:\?|:)?|key responsibilities|responsibilities|what you('ll| will) (?:do|need)|requirements|qualifications|role overview|mission and vision|who you are|skills required|benefits)/i.test(
          lines[0]
        ))
    ) {
      resultBlocks.push(`<h3><strong>${escapeHtml(lines[0])}</strong></h3>`);
      continue;
    }

    // Mixed block: check if there's a heading line followed by bullets or text
    let inList = false;
    let listItems: string[] = [];
    let currentParagraphLines: string[] = [];
    const blockParts: string[] = [];

    const flushList = () => {
      if (listItems.length > 0) {
        blockParts.push(`<ul>${listItems.join('')}</ul>`);
        listItems = [];
        inList = false;
      }
    };

    const flushParagraph = () => {
      if (currentParagraphLines.length > 0) {
        blockParts.push(`<p>${currentParagraphLines.join('<br/>')}</p>`);
        currentParagraphLines = [];
      }
    };

    for (const line of lines) {
      if (/^[•\-\*–]\s+/.test(line)) {
        flushParagraph();
        inList = true;
        listItems.push(`<li>${escapeHtml(line.replace(/^[•\-\*–]\s+/, ''))}</li>`);
      } else if (
        line.length < 75 &&
        (line.endsWith(':') ||
          /^(?:about (?:us|the team|the role|cred|meesho|inmobi|razorpay)|what is [^?]+(?:\?|:)?|key responsibilities|responsibilities|what you('ll| will) (?:do|need)|requirements|qualifications|role overview|mission and vision|who you are|skills required|benefits)/i.test(
            line
          ))
      ) {
        flushList();
        flushParagraph();
        blockParts.push(`<h3><strong>${escapeHtml(line)}</strong></h3>`);
      } else {
        flushList();
        currentParagraphLines.push(escapeHtml(line));
      }
    }
    flushList();
    flushParagraph();

    if (blockParts.length > 0) {
      resultBlocks.push(blockParts.join(''));
    }
  }

  return resultBlocks.join('');
}

/**
 * Escapes characters for embedding safe plain text into HTML.
 */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Master description normalizer:
 * Takes raw description from any source (HTML, entity-encoded HTML, plain text).
 * Produces clean, sanitized HTML with safe formatting and decoded entities.
 */
export function normalizeJobDescription(rawDescription: string): string {
  if (!rawDescription || !rawDescription.trim()) return '';

  let processed = rawDescription.trim();

  // 1. If content is entity-encoded HTML (e.g. &lt;div...&gt; from Greenhouse), decode entities first
  if (isEntityEncodedHtml(processed)) {
    processed = decodeHtmlEntities(processed);
  }

  // 2. If it contains HTML markup, sanitize it
  if (isHtmlContent(processed)) {
    return sanitizeHtmlDescription(processed);
  }

  // 3. Otherwise treat as plain text: decode any residual entities (e.g. &bull;, &nbsp;) before formatting
  const decodedText = decodeHtmlEntities(processed);
  return formatPlainTextToHtml(decodedText);
}

/**
 * Converts HTML description to clean plain text for NLP indexing,
 * skill detection, experience classification, and taxonomy matching.
 */
export function stripHtmlToPlainText(content: string): string {
  if (!content) return '';

  let text = content;

  // 1. If entity-encoded HTML, decode first
  if (isEntityEncodedHtml(text)) {
    text = decodeHtmlEntities(text);
  }

  // 2. Remove script and style elements completely
  text = text
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '');

  // 3. Convert block/break tags to newlines and list items to bullets
  text = text
    .replace(/<br\s*[\/]?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|tr)>/gi, '\n\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<\/li>/gi, '\n');

  // 4. Strip all remaining HTML tags
  text = text.replace(/<[^>]+>/g, '');

  // 5. Decode HTML entities in text
  text = decodeHtmlEntities(text);

  // 6. Normalize whitespace
  return text
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

export type DescriptionCompleteness = 'FULL' | 'PARTIAL' | 'UNKNOWN';

/**
 * Assesses whether a provider description is FULL, PARTIAL (truncated snippet),
 * or UNKNOWN (missing/too short), without fabricating missing content.
 */
export function assessDescriptionCompleteness(
  rawOrNormalizedDescription?: string | null,
  source?: string | null
): DescriptionCompleteness {
  if (!rawOrNormalizedDescription || !rawOrNormalizedDescription.trim()) {
    return 'UNKNOWN';
  }
  const plain = stripHtmlToPlainText(rawOrNormalizedDescription);
  if (!plain || plain.length < 40) {
    return 'UNKNOWN';
  }

  const trimmedPlain = plain.trim();
  const hasTrailingEllipsis = /(\.{3}|…)\s*$/.test(trimmedPlain);

  // Adzuna search API returns ~500-char snippets ending with '...' or '…'
  if (hasTrailingEllipsis && trimmedPlain.length <= 650) {
    return 'PARTIAL';
  }
  if ((source || '').toUpperCase() === 'ADZUNA' && trimmedPlain.length <= 560) {
    return 'PARTIAL';
  }

  return 'FULL';
}

/**
 * Prevents overwriting a previously stored FULL (or longer) description
 * with a shorter or partial provider snippet.
 */
export function shouldReplaceStoredDescription(params: {
  existingDescription?: string | null;
  existingCompleteness?: string | null;
  incomingDescription: string;
  incomingCompleteness: DescriptionCompleteness;
}): boolean {
  const { existingDescription, existingCompleteness, incomingDescription, incomingCompleteness } = params;
  if (!existingDescription || !existingDescription.trim()) {
    return Boolean(incomingDescription && incomingDescription.trim());
  }
  if (!incomingDescription || !incomingDescription.trim()) {
    return false;
  }
  if (existingCompleteness === 'FULL' && incomingCompleteness !== 'FULL') {
    return false;
  }
  if (incomingCompleteness === 'FULL' && existingCompleteness !== 'FULL') {
    return true;
  }
  return incomingDescription.length >= existingDescription.length;
}
