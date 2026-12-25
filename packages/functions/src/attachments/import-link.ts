// Saving a link to read later (#48): the page is fetched by a function,
// never the browser (other sites forbid that), and kept as text beside
// the record, and as an article on it to read in the app (2026-12-25);
// a link to a PDF becomes that PDF, whose text the upload trigger then
// reads. Over small interfaces, so it runs in specs.
import { escapeMarkdown } from '@mossgoblin/schema';
import { READER_MAX, readerMarkdown } from '../reader/article';
import { decodeBody } from '../reader/fetch';
import { cut } from '../reader/markdown';
import { type Fetched, type PageFetcher, fileNameFrom, pageText } from './import';
import { MAX_TEXT, TEXT_METADATA } from './process';

export interface ImportStore {
  write(
    path: string,
    bytes: Uint8Array,
    contentType: string,
    metadata?: Record<string, string>,
  ): Promise<void>;
  /** Merges fields into the attachment's record. */
  update(uid: string, id: string, fields: Record<string, unknown>): Promise<void>;
}

/** What import looks at in a new record. */
export interface LinkRecord {
  kind?: unknown;
  url?: unknown;
  name?: unknown;
  textPath?: unknown;
  importError?: unknown;
}

export type ImportOutcome = 'page' | 'pdf' | 'failed' | 'skipped';

/** The least markdown that is an article, as reader mode has it (#163). */
const ARTICLE_MIN = 80;
const TEXT_PAGE = /^text\/plain\b/i;
const PAGE = /^(?:text\/html|application\/xhtml\+xml|text\/plain)\b/i;

/** Whether what a link answered with is a PDF, whatever it says it is. */
export function isPdf(page: Fetched): boolean {
  return new TextDecoder().decode(page.bytes.slice(0, 5)) === '%PDF-';
}

/** A page's bytes as text, or a reason it is no page. */
function sourceOf(page: Fetched): string {
  if (!PAGE.test(page.contentType)) {
    throw new Error(`not a page or a PDF (${page.contentType})`);
  }
  return decodeBody(page.bytes, page.contentType);
}

/** What the record says of a page's article, by the names a feed item has. */
export type ArticleFields = {
  readerState: 'done' | 'failed';
  readerContent?: string;
  readerError?: string;
};

/**
 * A page's article as the app reads it (2026-12-25), or that there is
 * none to find. A plain text page is its own words, markdown's
 * characters and `<` escaped so they stay words, however short.
 * `name` is the record's own, so the page's copy of it is not shown
 * twice. Throws a reason when it is no page.
 */
export function articleOf(page: Fetched, url: string, name: string): ArticleFields {
  const source = sourceOf(page);
  let markdown = '';
  try {
    markdown = TEXT_PAGE.test(page.contentType)
      ? escapeMarkdown(plainOf(source)).replace(/</g, '\\<')
      : readerMarkdown(source, url, name);
  } catch (err) {
    console.warn('no article read', err);
  }
  return markdown.length >= (TEXT_PAGE.test(page.contentType) ? 1 : ARTICLE_MIN)
    ? { readerState: 'done', readerContent: markdown }
    : { readerState: 'failed', readerError: 'could not find the article on the page' };
}

/** A text file's words, one kind of line end, cut to what an article may be. */
function plainOf(source: string): string {
  const text = source.replace(/\r\n?/g, '\n').trim();
  return text.length <= READER_MAX ? text : cut(text, READER_MAX);
}

/** What a fetched link is kept as: the fields for its record. */
export type Kept =
  | { outcome: 'pdf'; fields: Record<string, unknown> }
  | { outcome: 'page'; fields: ArticleFields & { textPath: string; name?: string } };

/**
 * Keeps what a link answered with: a PDF as the attachment's file (kind
 * pdf), a page as its title, its text and its article. Writes the file
 * and answers the record's fields; throws a reason for anything else.
 */
export async function keepPage(
  store: Pick<ImportStore, 'write'>,
  page: Fetched,
  uid: string,
  id: string,
  link: { url: string; name: string },
): Promise<Kept> {
  const { url } = link;
  const name = link.name.trim();
  const named = name && name !== url;
  if (isPdf(page)) {
    const file = fileNameFrom(url);
    const path = `users/${uid}/attachments/${id}/${file}`;
    // Unmarked, so the upload trigger checks it and reads its text.
    await store.write(path, page.bytes, 'application/pdf');
    return {
      outcome: 'pdf',
      fields: {
        kind: 'pdf',
        path,
        contentType: 'application/pdf',
        size: page.bytes.length,
        ...(named ? {} : { name: file }),
      },
    };
  }
  const source = sourceOf(page);
  const { title, text } = TEXT_PAGE.test(page.contentType)
    ? { title: '', text: source }
    : pageText(source);
  const article = articleOf(page, url, named ? name : title || url);
  const textPath = `users/${uid}/attachments/${id}/text_page.txt`;
  await store.write(
    textPath,
    new TextEncoder().encode(text.slice(0, MAX_TEXT)),
    'text/plain; charset=utf-8',
    TEXT_METADATA,
  );
  return {
    outcome: 'page',
    fields: { textPath, ...(named || !title ? {} : { name: title }), ...article },
  };
}

/**
 * Imports a new link record: what `keepPage` makes of its page.
 * Anything else, or a fetch that fails, is said in `importError`; the
 * link itself stays. A page whose article is not found is imported all
 * the same, with its text and title (2026-12-25).
 */
export async function importLink(
  store: ImportStore,
  fetchPage: PageFetcher,
  uid: string,
  id: string,
  record: LinkRecord,
): Promise<ImportOutcome> {
  if (record.kind !== 'link' || typeof record.url !== 'string') return 'skipped';
  if (record.textPath !== undefined || record.importError !== undefined) return 'skipped';
  const url = record.url;
  const name = typeof record.name === 'string' ? record.name : '';
  try {
    const kept = await keepPage(store, await fetchPage(url), uid, id, { url, name });
    await store.update(uid, id, kept.fields);
    return kept.outcome;
  } catch (err) {
    await store.update(uid, id, { importError: err instanceof Error ? err.message : String(err) });
    return 'failed';
  }
}
