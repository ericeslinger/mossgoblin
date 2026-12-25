import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ArticleBody, articleHtml, articleHtmlOf } from './article-body';
import { ReaderService } from './reader.service';

describe('articleHtml', () => {
  it('draws a pipe table the converter wrote as a table, its page text as words (#313)', () => {
    const md = [
      '| Chair | Note |',
      '| --- | --- |',
      '| Eames \\| lounge | \\[\\[name\\]\\] - \\[ \\] do this @goblin \\#tag |',
      '| *Total* | [link](https://x.test/a\\|b) |',
    ].join('\n');
    const html = articleHtml(md, true);
    // It scrolls in its own box, so the keys can reach it.
    expect(html).toContain('<table tabindex="0">');
    expect(html).toContain('<th>Chair</th>');
    expect(html).toContain('<td>Eames | lounge</td>');
    expect(html).toContain('<td>[[name]] - [ ] do this @goblin #tag</td>');
    expect(html).toContain('<td><strong>Total</strong></td>');
    expect(html).toContain('href="https://x.test/a%7Cb"');
    expect(html).not.toContain('wikilink');
    expect(html).not.toContain('checkbox');
  });
});

@Component({
  imports: [ArticleBody],
  template: `<div appArticleBody [html]="html()"></div>`,
})
class Host {
  readonly text = signal<string | undefined>(undefined);
  readonly html = articleHtmlOf(this.text);
}

describe('ArticleBody', () => {
  function render(images = true) {
    const reader = { images: signal(images) };
    TestBed.configureTestingModule({
      providers: [{ provide: ReaderService, useValue: reader }],
    });
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const show = (text: string | undefined) => {
      fixture.componentInstance.text.set(text);
      fixture.detectChanges();
    };
    return { el: el.querySelector<HTMLElement>('.body')!, show, reader, fixture };
  }

  it('draws the text, with images as the gardener has them', () => {
    const { el, show, reader, fixture } = render();
    expect(el.innerHTML).toBe('');
    show('Three *chairs* ![a chair](https://x.test/c.png)');
    expect(el.querySelector('strong')?.textContent).toBe('chairs');
    expect(el.querySelector('img')?.getAttribute('referrerpolicy')).toBe('no-referrer');
    reader.images.set(false);
    fixture.detectChanges();
    expect(el.querySelector('img')).toBeNull();
    expect(el.querySelector('strong')?.textContent).toBe('chairs');
  });

  it('opens a link in a new tab, never over the app', () => {
    const { el, show } = render();
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    show('See [the page](https://x.test/a).');
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    el.querySelector('a')!.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(open).toHaveBeenCalledWith('https://x.test/a', '_blank', 'noopener');
    open.mockRestore();
  });
});
