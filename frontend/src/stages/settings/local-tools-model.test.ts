import { describe, expect, it } from 'vitest';
import { pdfBackendOptions, pdfReaderSummary, toolStatusText } from './local-tools-model';
import type { PdfTextStatus } from '../../api';

const base: PdfTextStatus = {
  setting: 'auto',
  active: 'pdftotext',
  message: null,
  backends: [
    { name: 'pdftotext', label: 'pdftotext (poppler)', status: 'found', path: '/opt/homebrew/bin/pdftotext', detail: null },
    { name: 'pdfium', label: 'Pdfium', status: 'missing', path: null, detail: 'Not found' },
  ],
};

describe('local tools model', () => {
  it('names every status in words', () => {
    expect(toolStatusText({ status: 'found' })).toBe('Found');
    expect(toolStatusText({ status: 'unsafe' })).toBe('Blocked');
    expect(toolStatusText({ status: 'missing' })).toBe('Not installed');
  });
});

describe('PDF text reader (desktop-core-portable D6)', () => {
  it('offers automatic first, then each reader', () => {
    expect(pdfBackendOptions.map((o) => o.value)).toEqual(['auto', 'pdftotext', 'pdfium']);
    expect(pdfBackendOptions[0]?.label).toBe('Automatic');
  });

  it('says which reader is in use', () => {
    expect(pdfReaderSummary(base)).toBe('Reading PDFs with pdftotext.');
    expect(pdfReaderSummary({ ...base, active: 'pdfium' })).toBe('Reading PDFs with Pdfium.');
  });

  it('gives the DOCX or TXT copy, never an install command, when no reader works', () => {
    const none = { ...base, active: null, message: "PDF reading isn't available. Upload a DOCX or TXT instead." };
    expect(pdfReaderSummary(none)).toBe("PDF reading isn't available. Upload a DOCX or TXT instead.");
    expect(pdfReaderSummary({ ...none, message: null })).toMatch(/isn't available/);
    expect(pdfReaderSummary(none)).not.toMatch(/brew|install/i);
  });
});
