import { memo, useEffect, useRef, type MouseEvent } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ImageOff } from 'lucide-react';
import type { ScrollSync } from './NoteEditor';

type MdNode = { type: string; value?: string; children?: MdNode[] };

/**
 * Raw HTML in a note is shown as the text it is, never parsed (decisions.md "Notes: the preview"): every `html`
 * node of the Markdown tree becomes a text node. There is no rehype-raw, and the lint's "no HTML" rules stay on.
 */
export function remarkHtmlAsText() {
  const walk = (n: MdNode) => {
    if (n.type === 'html') n.type = 'text';
    n.children?.forEach(walk);
  };
  return (tree: MdNode) => walk(tree);
}

/** Links leave the app only through main's guard (http and https, to the system browser). */
function openLink(e: MouseEvent<HTMLAnchorElement>, href: string | undefined): void {
  e.preventDefault();
  if (href && /^https?:\/\//i.test(href)) void window.anubis.openExternal(href).catch(() => undefined);
}

const COMPONENTS: Components = {
  a: ({ href, children }) => (
    <a href={href} title={href} onClick={(e) => openLink(e, href)} rel="noreferrer">
      {children}
    </a>
  ),
  // The CSP blocks remote images, and local ones are not offered: the alt text stands in, as a small placeholder.
  img: ({ alt, src }) => (
    <span className="md-img" title={typeof src === 'string' ? src : undefined} data-testid="md-img">
      <ImageOff size={12} aria-hidden /> {alt || 'image'}
    </span>
  ),
  input: ({ type, checked }) => (type === 'checkbox' ? <input type="checkbox" checked={!!checked} readOnly disabled /> : null),
};

/** The rendered note: GitHub-flavoured Markdown (tables, task lists, strikethrough) as React elements only. */
export const NotePreview = memo(function NotePreview({ text, sync }: { text: string; sync?: ScrollSync }) {
  const box = useRef<HTMLDivElement>(null);
  const following = useRef(false);
  useEffect(() => {
    if (!sync?.scrollTo) return;
    sync.scrollTo.current = (ratio) => {
      const el = box.current;
      if (!el) return;
      const top = Math.round(ratio * Math.max(0, el.scrollHeight - el.clientHeight));
      // Only a real change fires a scroll event; the flag stops that one from echoing back to the editor.
      if (Math.abs(el.scrollTop - top) < 1) return;
      following.current = true;
      el.scrollTop = top;
    };
    return () => {
      if (sync.scrollTo) sync.scrollTo.current = null;
    };
  }, [sync]);
  return (
    <div
      ref={box}
      className="note-preview md"
      data-testid="note-preview"
      tabIndex={0}
      aria-label="Preview"
      onScroll={(e) => {
        if (following.current) {
          following.current = false;
          return;
        }
        const el = e.currentTarget;
        const max = el.scrollHeight - el.clientHeight;
        sync?.onScroll?.(max > 0 ? el.scrollTop / max : 0);
      }}
    >
      <Markdown remarkPlugins={[remarkGfm, remarkHtmlAsText]} components={COMPONENTS}>
        {text}
      </Markdown>
    </div>
  );
});
