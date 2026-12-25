import { Component, ElementRef, type Signal, computed, inject, input } from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { renderNoteHtml } from '@mossgoblin/editor';
import { ReaderService } from './reader.service';

/**
 * The article's HTML for the page (#162): the stored markdown rendered
 * as a note is (`renderNoteHtml`, sanitized, http and https sources
 * only), images lazy and sent with no referrer, or replaced by their
 * words when the gardener has images off. A table scrolls in its own
 * box, so it takes the focus, for the keys to scroll it (2026-11-17).
 */
export function articleHtml(markdown: string, images: boolean): string {
  const html = renderNoteHtml(markdown).replace(/<table>/g, '<table tabindex="0">');
  return images
    ? html.replace(/<img\b/g, '<img loading="lazy" referrerpolicy="no-referrer"')
    : html.replace(/<img\b[^>]*?(?:\salt="([^"]*)")?[^>]*>/g, (_, alt: string | undefined) =>
        alt ? `<span class="no-image">[${alt}]</span>` : '',
      );
}

/**
 * An article's HTML from its markdown, with images as the gardener has
 * them, for `ArticleBody` or an `innerHTML`; undefined for no article.
 * Drawn once per text (2026-11-17): made from the text alone, so a
 * change to the record that leaves its text as it was (opened, so read;
 * saved) does not draw it again. Drawn again, a table or code scrolled
 * sideways went back to its start and a selection was lost. Call it in
 * an injection context.
 */
export function articleHtmlOf(markdown: () => string | undefined): Signal<SafeHtml | undefined> {
  const reader = inject(ReaderService);
  const sanitizer = inject(DomSanitizer);
  const text = computed(markdown);
  return computed(() => {
    const md = text();
    // Sanitized by renderNoteHtml (rehype-sanitize); Angular's own pass
    // would strip the image attributes, so it is trusted as it is.
    return md === undefined
      ? undefined
      : sanitizer.bypassSecurityTrustHtml(articleHtml(md, reader.images()));
  });
}

/**
 * The text of an article, the Reader's (#162) and the reading queue's
 * alike (2026-12-25): the HTML `articleHtmlOf` made, its styles, and
 * its links, which open in a new tab. The element is the text's own
 * box, classed `body`.
 */
@Component({
  selector: 'div[appArticleBody]',
  host: { class: 'body', '[innerHTML]': "html() ?? ''", '(click)': 'openLink($event)' },
  template: '',
  styles: `
    :host {
      line-height: 1.55;
      overflow-wrap: anywhere;
    }
    /* The article's HTML is injected, so these pierce the component's scope;
       the class keeps their weight over the app's own element styles. */
    :host(.body) ::ng-deep :is(h2, h3, h4) {
      margin: 1.2em 0 0.4em;
    }
    :host(.body) ::ng-deep img,
    :host(.body) ::ng-deep video,
    :host(.body) ::ng-deep table {
      max-width: 100%;
      height: auto;
    }
    /*
     * A wide table scrolls in its own box, never the page; its cells
     * keep their words whole (2026-11-17, #313), and the empty header
     * row the converter writes for a table without one is not drawn.
     */
    :host(.body) ::ng-deep table {
      display: block;
      overflow-x: auto;
      border-collapse: collapse;
      margin: 0.8em 0;
    }
    :host(.body) ::ng-deep :is(th, td) {
      padding: var(--space-1) var(--space-2);
      border-bottom: 1px solid var(--rule);
      text-align: start;
      vertical-align: top;
      overflow-wrap: break-word;
    }
    :host(.body) ::ng-deep thead:not(:has(th:not(:empty))) {
      display: none;
    }
    :host(.body) ::ng-deep pre {
      overflow-x: auto;
      padding: var(--space-2);
      background: var(--chip-bg);
      border-radius: var(--radius-control);
    }
    :host(.body) ::ng-deep blockquote {
      margin: 0.8em 0;
      padding-left: var(--space-3);
      border-left: 3px solid var(--rule);
      color: var(--quiet);
    }
    :host(.body) ::ng-deep .no-image {
      color: var(--quiet);
      font-style: italic;
    }
  `,
})
export class ArticleBody {
  readonly html = input.required<SafeHtml | undefined>();
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  /** A link in the article opens in a new tab, never over the app. */
  protected openLink(event: MouseEvent): void {
    const a = (event.target as HTMLElement).closest('a[href]') as HTMLAnchorElement | null;
    if (!a) return;
    event.preventDefault();
    // A footnote's link to a place in the article scrolls to it: left to
    // the page it would resolve against the app's base href and leave the
    // article (review on #167).
    const fragment = a.getAttribute('href') ?? '';
    if (fragment.startsWith('#')) {
      let id = fragment.slice(1);
      try {
        id = decodeURIComponent(id);
      } catch {
        // A malformed escape: the name as written, then (review on #167).
      }
      const target =
        this.host.querySelector(`#${CSS.escape(id)}`) ??
        this.host.querySelector(`[name="${CSS.escape(id)}"]`);
      target?.scrollIntoView({ block: 'start' });
      return;
    }
    window.open(a.href, '_blank', 'noopener');
  }
}
