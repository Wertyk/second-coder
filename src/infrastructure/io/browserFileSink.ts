import type { FileSinkPort } from "../../application/ports/browser";

export const browserFileSink: FileSinkPort = {
  download(filename, content, mimeType) {
    const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  },
};
