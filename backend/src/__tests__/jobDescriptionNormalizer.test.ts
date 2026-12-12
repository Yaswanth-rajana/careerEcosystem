import assert from 'assert';
import {
  decodeHtmlEntities,
  isHtmlContent,
  isEntityEncodedHtml,
  isSafeUrl,
  sanitizeHtmlDescription,
  formatPlainTextToHtml,
  normalizeJobDescription,
  stripHtmlToPlainText,
} from '../services/jobs/jobDescriptionNormalizer';

console.log('🧪 Starting PATHWAY.ECO Job Description Normalizer & Sanitizer Test Suite...\n');

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void) {
  try {
    fn();
    console.log(`  ✓ PASSED: ${name}`);
    passed++;
  } catch (err: any) {
    console.error(`  ❌ FAILED: ${name}`);
    console.error('    Error:', err.message);
    failed++;
  }
}

// ============================================================================
// 1. HTML Description Conversion & Rendering
// ============================================================================
test('1.1. Converts HTML description and removes styling/class attributes while keeping clean markup', () => {
  const input = `<div class="content-intro" style="color: red;"><p class="p1">Razorpay is a <strong>fintech</strong> powerhouse.</p></div>`;
  const result = normalizeJobDescription(input);
  assert.ok(!result.includes('class="content-intro"'), 'Must strip class attributes');
  assert.ok(!result.includes('style="color: red;"'), 'Must strip style attributes');
  assert.ok(result.includes('<p>Razorpay is a <strong>fintech</strong> powerhouse.</p>'), 'Must preserve clean semantic markup');
});

test('1.2. Preserves safe line breaks and inline emphasis', () => {
  const input = `<p>Line one.<br/>Line two with <em>emphasis</em> and <u>underline</u>.</p>`;
  const result = normalizeJobDescription(input);
  assert.ok(result.includes('<br/>'), 'Must preserve <br/>');
  assert.ok(result.includes('<em>emphasis</em>'), 'Must preserve <em>');
  assert.ok(result.includes('<u>underline</u>'), 'Must preserve <u>');
});

// ============================================================================
// 2. Paragraph and Heading Preservation
// ============================================================================
test('2.1. Preserves semantic headings h1 through h6 in HTML', () => {
  const input = `<h2>About the Role</h2><p>Overview text.</p><h3>Requirements</h3><p>Requirement text.</p>`;
  const result = normalizeJobDescription(input);
  assert.ok(result.includes('<h2>About the Role</h2>'), 'Must preserve h2');
  assert.ok(result.includes('<h3>Requirements</h3>'), 'Must preserve h3');
  assert.ok(result.includes('<p>Overview text.</p>'), 'Must preserve paragraphs');
});

test('2.2. Converts plain-text headings ending with colon or known section titles into bold headings', () => {
  const input = `About the Team\n\nWe build scalable distributed systems.\n\nKey Responsibilities:\n• Build APIs\n• Own microservices`;
  const result = normalizeJobDescription(input);
  assert.ok(result.includes('<h3><strong>About the Team</strong></h3>'), 'Must convert section title to heading');
  assert.ok(result.includes('<h3><strong>Key Responsibilities:</strong></h3>'), 'Must convert heading with colon');
});

// ============================================================================
// 3. Bullet-List & Numbered List Preservation
// ============================================================================
test('3.1. Preserves unordered lists and removes list styling attributes', () => {
  const input = `<ul style="list-style: square;"><li class="item">5+ years React</li><li class="item">Node.js expertise</li></ul>`;
  const result = normalizeJobDescription(input);
  assert.ok(result.includes('<ul><li>5+ years React</li><li>Node.js expertise</li></ul>'), 'Must preserve clean list');
  assert.ok(!result.includes('style='), 'Must not contain style');
  assert.ok(!result.includes('class='), 'Must not contain class');
});

test('3.2. Preserves ordered lists', () => {
  const input = `<ol><li>Initial screening</li><li>Technical round</li><li>Executive interview</li></ol>`;
  const result = normalizeJobDescription(input);
  assert.ok(result.includes('<ol><li>Initial screening</li><li>Technical round</li><li>Executive interview</li></ol>'));
});

test('3.3. Converts plain-text bullet markers into structured <ul><li> elements', () => {
  const input = `Requirements:\n• 3+ years experience with Go\n- Experience with Kubernetes\n* Familiarity with Kafka`;
  const result = normalizeJobDescription(input);
  assert.ok(result.includes('<ul>'), 'Must create <ul>');
  assert.ok(result.includes('<li>3+ years experience with Go</li>'), 'Must format bullet line 1');
  assert.ok(result.includes('<li>Experience with Kubernetes</li>'), 'Must format bullet line 2');
  assert.ok(result.includes('<li>Familiarity with Kafka</li>'), 'Must format bullet line 3');
});

test('3.4. Converts plain-text numbered lists into structured <ol><li> elements', () => {
  const input = `1. First step\n2. Second step\n3. Third step`;
  const result = normalizeJobDescription(input);
  assert.ok(result.includes('<ol><li>First step</li><li>Second step</li><li>Third step</li></ol>'));
});

// ============================================================================
// 4. HTML Entity Decoding
// ============================================================================
test('4.1. Decodes common named HTML entities in single pass', () => {
  const input = `Experience in C &amp; C++ &bull; 5&nbsp;years &mdash; salary &euro;80,000 &quot;negotiable&quot;`;
  const decoded = decodeHtmlEntities(input);
  assert.strictEqual(decoded, `Experience in C & C++ • 5 years — salary €80,000 "negotiable"`);
});

test('4.2. Decodes decimal and hex numeric entities', () => {
  const input = `Hello&#160;World&#x21; Copyright &#169; 2026`;
  const decoded = decodeHtmlEntities(input);
  assert.strictEqual(decoded, `Hello World! Copyright © 2026`);
});

test('4.3. Preserves entities when rendering plain text without corrupting tag markers', () => {
  const input = `Skills: React &amp; Next.js &bull; TypeScript`;
  const result = normalizeJobDescription(input);
  assert.ok(result.includes('React &amp; Next.js • TypeScript') || result.includes('React & Next.js • TypeScript'));
});

// ============================================================================
// 5. Plain-Text Descriptions
// ============================================================================
test('5.1. Formats multi-paragraph plain text into semantic <p> elements', () => {
  const input = `First paragraph about company.\n\nSecond paragraph about engineering culture.\n\nThird paragraph about perks.`;
  const result = normalizeJobDescription(input);
  assert.ok(result.includes('<p>First paragraph about company.</p>'));
  assert.ok(result.includes('<p>Second paragraph about engineering culture.</p>'));
  assert.ok(result.includes('<p>Third paragraph about perks.</p>'));
});

test('5.2. Handles empty or whitespace-only descriptions gracefully', () => {
  assert.strictEqual(normalizeJobDescription(''), '');
  assert.strictEqual(normalizeJobDescription('   \n  \t '), '');
});

// ============================================================================
// 6. Malformed HTML
// ============================================================================
test('6.1. Handles unclosed tags without crashing', () => {
  const input = `<p>Unclosed paragraph with <strong>bold text without closing`;
  const result = normalizeJobDescription(input);
  assert.ok(typeof result === 'string');
  assert.ok(result.includes('Unclosed paragraph with'));
  assert.ok(result.includes('bold text without closing'));
});

test('6.2. Handles stray angle brackets gracefully', () => {
  const input = `<p>Experience > 5 years and salary < $100k</p>`;
  const result = normalizeJobDescription(input);
  assert.ok(result.includes('Experience'));
  assert.ok(result.includes('5 years'));
});

test('6.3. Handles malformed attribute syntax without crashing', () => {
  const input = `<a href="https://example.com" class="some"unquoted=val>Link</a>`;
  const result = normalizeJobDescription(input);
  assert.ok(result.includes('https://example.com'));
  assert.ok(result.includes('Link</a>'));
});

// ============================================================================
// 7. Script and Unsafe Element Removal
// ============================================================================
test('7.1. Completely removes script tags and their inner JavaScript contents', () => {
  const input = `<p>Safe text.</p><script>alert("XSS vulnerable!"); window.location="http://evil.com";</script><p>More safe text.</p>`;
  const result = normalizeJobDescription(input);
  assert.ok(!result.includes('<script>'), 'Must not contain <script>');
  assert.ok(!result.includes('alert('), 'Must strip script contents');
  assert.ok(!result.includes('evil.com'), 'Must strip script URL');
  assert.ok(result.includes('<p>Safe text.</p>'), 'Must keep safe content');
  assert.ok(result.includes('<p>More safe text.</p>'), 'Must keep more safe content');
});

test('7.2. Completely removes style tags and their inner CSS contents', () => {
  const input = `<style>body { display: none; } .p1 { color: red; }</style><p>Visible content.</p>`;
  const result = normalizeJobDescription(input);
  assert.ok(!result.includes('<style>'), 'Must not contain <style>');
  assert.ok(!result.includes('display: none'), 'Must strip CSS rules');
  assert.ok(result.includes('<p>Visible content.</p>'), 'Must preserve HTML');
});

test('7.3. Completely removes iframes, objects, embeds, forms, and svgs', () => {
  const input = `<div><iframe src="https://evil.com"></iframe><form action="/steal"><input type="password"/></form><svg onload="alert(1)"><circle/></svg><p>Legitimate job.</p></div>`;
  const result = normalizeJobDescription(input);
  assert.ok(!result.includes('iframe'), 'Must strip iframe');
  assert.ok(!result.includes('form'), 'Must strip form');
  assert.ok(!result.includes('input'), 'Must strip input');
  assert.ok(!result.includes('svg'), 'Must strip svg');
  assert.ok(!result.includes('onload'), 'Must strip onload');
  assert.ok(result.includes('Legitimate job.'), 'Must preserve job text');
});

test('7.4. Strips inline event handlers (onclick, onmouseover, onerror, etc.) from allowed tags', () => {
  const input = `<p onclick="alert('click')" onmouseover="alert('hover')">Text <strong onmouseenter="exploit()">bold</strong></p>`;
  const result = normalizeJobDescription(input);
  assert.ok(!result.includes('onclick'), 'Must strip onclick');
  assert.ok(!result.includes('onmouseover'), 'Must strip onmouseover');
  assert.ok(!result.includes('onmouseenter'), 'Must strip onmouseenter');
  assert.ok(result.includes('<p>Text <strong>bold</strong></p>'), 'Must preserve clean tags');
});

// ============================================================================
// 8. Unsafe URL Rejection
// ============================================================================
test('8.1. Strips dangerous javascript: protocol URLs from hyperlinks', () => {
  const input = `<a href="javascript:alert(document.cookie)">Click for bonus</a>`;
  const result = normalizeJobDescription(input);
  assert.ok(!result.includes('javascript:'), 'Must strip javascript: URL');
  assert.ok(!result.includes('alert('), 'Must not execute alert');
  assert.ok(result.includes('Click for bonus'), 'Must preserve link text');
});

test('8.2. Strips data: and vbscript: URLs from hyperlinks', () => {
  const input = `<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">Data link</a><a href="vbscript:msgbox(1)">VBS link</a>`;
  const result = normalizeJobDescription(input);
  assert.ok(!result.includes('data:text/html'), 'Must strip data: URL');
  assert.ok(!result.includes('vbscript:'), 'Must strip vbscript: URL');
});

test('8.3. Preserves legitimate https://, http://, and mailto: hyperlinks with security attributes', () => {
  const input = `<a href="https://boards.greenhouse.io/inmobi/jobs/123">Apply Here</a> and email <a href="mailto:careers@inmobi.com">Support</a>`;
  const result = normalizeJobDescription(input);
  assert.ok(result.includes('href="https://boards.greenhouse.io/inmobi/jobs/123"'), 'Must keep https URL');
  assert.ok(result.includes('target="_blank"'), 'Must enforce target="_blank"');
  assert.ok(result.includes('rel="noopener noreferrer"'), 'Must enforce rel="noopener noreferrer"');
  assert.ok(result.includes('href="mailto:careers@inmobi.com"'), 'Must keep mailto URL');
});

// ============================================================================
// 9. No Double Encoding & Single-Pass Decoding
// ============================================================================
test('9.1. Does not double-decode &amp;lt; to <', () => {
  const input = `&amp;lt;script&amp;gt;`;
  const decoded = decodeHtmlEntities(input);
  // Single pass turns &amp; -> & and leaves lt; intact, so result is &lt;script&gt;, NOT <script>
  assert.strictEqual(decoded, `&lt;script&gt;`, 'Must not double-decode nested entity');
});

test('9.2. Preserves literal ampersands in plain text titles (e.g. C & C++, R&D)', () => {
  const input = `We specialize in R&D and C & C++ development.`;
  const result = normalizeJobDescription(input);
  assert.ok(result.includes('R&amp;D') || result.includes('R&D'), 'Must preserve ampersand in R&D');
  assert.ok(result.includes('C &amp; C++') || result.includes('C & C++'), 'Must preserve ampersand in C & C++');
});

// ============================================================================
// 10. Greenhouse and Lever Description Compatibility
// ============================================================================
test('10.1. Normalizes Greenhouse entity-wrapped HTML payloads correctly', () => {
  const greenhouseRaw = `&lt;div class=&quot;content-intro&quot;&gt;&lt;p&gt;&lt;strong&gt;InMobi (Corporate)&lt;/strong&gt;&lt;/p&gt;\n&lt;p&gt;InMobi Group is a global technology company.&lt;/p&gt;&lt;/div&gt;&lt;ul&gt;&lt;li&gt;5+ years ML experience&lt;/li&gt;&lt;/ul&gt;`;
  const result = normalizeJobDescription(greenhouseRaw);
  assert.ok(!result.includes('&lt;div'), 'Must decode entity-wrapped HTML');
  assert.ok(!result.includes('class="content-intro"'), 'Must strip class attributes');
  assert.ok(result.includes('<p><strong>InMobi (Corporate)</strong></p>'), 'Must produce clean paragraph with bold');
  assert.ok(result.includes('<ul><li>5+ years ML experience</li></ul>'), 'Must produce clean list');
});

test('10.2. Normalizes Greenhouse raw HTML payloads with intro divs and lists', () => {
  const greenhouseHtml = `<div class="content-intro"><p>Razorpay is one of India’s leading full-stack fintech companies.</p></div><h3>What you'll do:</h3><ul><li>Lead PostgreSQL migrations</li><li>Optimize queries</li></ul>`;
  const result = normalizeJobDescription(greenhouseHtml);
  assert.ok(!result.includes('class="content-intro"'), 'Must strip intro class');
  assert.ok(result.includes('<p>Razorpay is one of India’s leading full-stack fintech companies.</p>'), 'Must preserve intro paragraph');
  assert.ok(result.includes("<h3>What you'll do:</h3>"), 'Must preserve h3 heading');
  assert.ok(result.includes('<ul><li>Lead PostgreSQL migrations</li><li>Optimize queries</li></ul>'), 'Must preserve list');
});

test('10.3. Normalizes Lever plain-text payloads with headers and bullet items', () => {
  const leverRaw = `what is CRED?\n \nCRED is an exclusive community for India’s most trustworthy individuals.\n \nhere’s what will be in store for you:\n• work on fraud detection pipelines\n• collaborate with engineering leads`;
  const result = normalizeJobDescription(leverRaw);
  assert.ok(result.includes('<h3><strong>what is CRED?</strong></h3>') || result.includes('<p>what is CRED?</p>'), 'Must preserve section header');
  assert.ok(result.includes('CRED is an exclusive community for India’s most trustworthy individuals.'), 'Must preserve text');
  assert.ok(result.includes('<ul>'), 'Must convert bullets to <ul>');
  assert.ok(result.includes('<li>work on fraud detection pipelines</li>'), 'Must format bullet 1');
  assert.ok(result.includes('<li>collaborate with engineering leads</li>'), 'Must format bullet 2');
});

test('10.4. stripHtmlToPlainText converts HTML cleanly for NLP indexing', () => {
  const htmlInput = `<div class="intro"><p>Hello <strong>World</strong>!</p><br/><ul><li>Skill 1</li><li>Skill 2</li></ul></div>`;
  const plainText = stripHtmlToPlainText(htmlInput);
  assert.ok(!plainText.includes('<'), 'Must not contain any HTML tags');
  assert.ok(!plainText.includes('>'), 'Must not contain closing tag brackets');
  assert.ok(plainText.includes('Hello World!'), 'Must preserve text');
  assert.ok(plainText.includes('• Skill 1'), 'Must convert li to bullet');
  assert.ok(plainText.includes('• Skill 2'), 'Must convert li to bullet');
});

console.log(`\n======================================================================`);
console.log(`Job Description Normalizer Tests Finished: ${passed} PASSED, ${failed} FAILED (Total: ${passed + failed})`);
console.log(`======================================================================\n`);

if (failed > 0) {
  process.exit(1);
}
