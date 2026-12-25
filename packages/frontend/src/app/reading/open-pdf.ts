import type { AttachmentsService } from '../attachments/attachments.service';

/**
 * Opens a saved PDF's file in a new tab, from the device or a download;
 * the message says why it did not, otherwise undefined.
 */
export async function openPdf(
  attachments: Pick<AttachmentsService, 'full'>,
  id: string,
): Promise<string | undefined> {
  // The tab opens within the tap, as phones require, then gets the file
  // once it is ready (review on #100).
  const tab = window.open('about:blank', '_blank');
  const url = await attachments.full(id);
  if (url && tab) {
    tab.location.href = url;
    return undefined;
  }
  if (url) return 'The browser blocked the new tab. Allow pop-ups to open it.';
  tab?.close();
  return 'This PDF is not on this device yet. Try again online.';
}
