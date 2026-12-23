/**
 * Hand a file to the browser's download manager (an export, a generated PDF). The browser saves it
 * where it saves downloads (usually Downloads); nothing leaves this computer.
 */
export function saveFile(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
  // Long enough for the download to start; the URL holds the whole file in memory.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
