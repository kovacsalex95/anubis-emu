/**
 * Atlassian Document Format → plain text. Jira descriptions are written by other people;
 * the page shows only this text, as a React text node. Nothing here produces or keeps HTML: a `<script>`
 * typed into Jira arrives as text in a `text` node and leaves as the same characters.
 * Covers paragraphs, headings, lists, code, quotes, tables, links (`text <url>`), mentions, emoji,
 * cards and breaks; any other node contributes the text of its children.
 */

const MAX_CHARS = 50_000;
const MAX_DEPTH = 40;

type Node = { type?: unknown; text?: unknown; attrs?: Record<string, unknown>; marks?: unknown; content?: unknown };

function asNode(x: unknown): Node | null {
  return x && typeof x === 'object' && !Array.isArray(x) ? (x as Node) : null;
}

function children(n: Node): Node[] {
  return Array.isArray(n.content) ? n.content.map(asNode).filter((c): c is Node => c !== null) : [];
}

function str(x: unknown): string {
  return typeof x === 'string' ? x : '';
}

function safeUrl(x: unknown): string {
  const s = str(x);
  return /^https?:\/\//i.test(s) ? s : '';
}

function linkOf(n: Node): string {
  if (!Array.isArray(n.marks)) return '';
  for (const m of n.marks) {
    const mark = asNode(m);
    if (mark?.type === 'link') return safeUrl(mark.attrs?.href);
  }
  return '';
}

function inline(n: Node, depth: number): string {
  if (depth > MAX_DEPTH) return '';
  switch (n.type) {
    case 'text': {
      const t = str(n.text);
      const href = linkOf(n);
      return href && href !== t ? `${t} <${href}>` : t;
    }
    case 'hardBreak':
      return '\n';
    case 'mention':
      return str(n.attrs?.text) || '@someone';
    case 'emoji':
      return str(n.attrs?.text) || str(n.attrs?.shortName);
    case 'inlineCard':
    case 'blockCard':
    case 'embedCard':
      return safeUrl(n.attrs?.url);
    case 'date': {
      const ts = Number(n.attrs?.timestamp);
      return Number.isFinite(ts) ? new Date(ts).toISOString().slice(0, 10) : '';
    }
    case 'status':
      return `[${str(n.attrs?.text)}]`;
    default:
      return children(n)
        .map((c) => inline(c, depth + 1))
        .join('');
  }
}

function indent(text: string, prefix: string, first = prefix): string {
  return text
    .split('\n')
    .map((l, i) => (i === 0 ? first : prefix) + l)
    .join('\n');
}

function block(n: Node, depth: number): string {
  if (depth > MAX_DEPTH) return '';
  const kids = children(n);
  switch (n.type) {
    case 'doc':
      return blocks(kids, depth + 1);
    case 'paragraph':
      return inline(n, depth);
    case 'heading':
      return inline(n, depth);
    case 'bulletList':
      return kids.map((li) => indent(blocks(children(li), depth + 2), '  ', '• ')).join('\n');
    case 'orderedList': {
      const start = Number(n.attrs?.order) || 1;
      return kids.map((li, i) => indent(blocks(children(li), depth + 2), '   ', `${start + i}. `)).join('\n');
    }
    case 'taskList':
      return kids.map((t) => `${t.attrs?.state === 'DONE' ? '[x]' : '[ ]'} ${inline(t, depth + 1)}`).join('\n');
    case 'codeBlock':
      return indent(kids.map((c) => str(c.text)).join(''), '    ');
    case 'blockquote':
      return indent(blocks(kids, depth + 1), '> ');
    case 'panel':
      return blocks(kids, depth + 1);
    case 'rule':
      return '———';
    case 'table':
      return kids
        .map((row) =>
          children(row)
            .map((cell) => blocks(children(cell), depth + 3).replace(/\n+/g, ' '))
            .join(' | '),
        )
        .join('\n');
    case 'mediaSingle':
    case 'mediaGroup':
    case 'media':
      return '[attachment]';
    case 'expand':
    case 'nestedExpand': {
      const title = str(n.attrs?.title);
      return [title, blocks(kids, depth + 1)].filter(Boolean).join('\n');
    }
    default:
      return kids.length ? blocks(kids, depth + 1) : inline(n, depth);
  }
}

function blocks(nodes: Node[], depth: number): string {
  return nodes
    .map((c) => block(c, depth))
    .filter((t) => t !== '')
    .join('\n\n');
}

export function adfToText(doc: unknown): string {
  if (typeof doc === 'string') return doc.slice(0, MAX_CHARS); // Jira's API v2 style plain text
  const n = asNode(doc);
  if (!n) return '';
  const text = block(n, 0).replace(/\n{3,}/g, '\n\n').trim();
  return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)}…` : text;
}
