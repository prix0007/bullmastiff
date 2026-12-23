import type { PdfBackend, PdfTextStatus, ToolRow } from '../../api';

/** A tool's status in words (the icon beside it is decoration: never colour or shape alone). */
export function toolStatusText(row: Pick<ToolRow, 'status'>): string {
  if (row.status === 'found') return 'Found';
  if (row.status === 'unsafe') return 'Blocked';
  return 'Not installed';
}

/** The icon for a status (aria-hidden; the text names it). */
export function toolStatusIcon(row: Pick<ToolRow, 'status'>): string {
  if (row.status === 'found') return 'check-circle';
  if (row.status === 'unsafe') return 'exclamation-triangle';
  return 'x-circle';
}

/** Where a found tool came from. */
export function toolSourceText(source: ToolRow['source']): string {
  switch (source) {
    case 'override':
      return 'Your override';
    case 'bundled':
      return 'Bundled with the app';
    case 'known':
      return 'Install folder';
    case 'path':
      return 'PATH';
    default:
      return '';
  }
}

/** The PDF text reader choices (desktop-core-portable D6), Automatic first. */
export const pdfBackendOptions: readonly { value: PdfBackend; label: string }[] = [
  { value: 'auto', label: 'Automatic' },
  { value: 'pdftotext', label: 'pdftotext' },
  { value: 'pdfium', label: 'Pdfium' },
];

/** Which reader is in use, or the plain copy when none works (never an install command). */
export function pdfReaderSummary(s: Pick<PdfTextStatus, 'active' | 'message'>): string {
  if (s.active === 'pdftotext') return 'Reading PDFs with pdftotext.';
  if (s.active === 'pdfium') return 'Reading PDFs with Pdfium.';
  return s.message ?? "PDF reading isn't available. Upload a DOCX or TXT instead.";
}
