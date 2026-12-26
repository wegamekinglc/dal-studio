export function downloadBlob(payload: Blob, fileName: string): void {
  const url = URL.createObjectURL(payload);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}
