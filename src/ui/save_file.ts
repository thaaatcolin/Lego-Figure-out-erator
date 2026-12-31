interface DownloadsCapability {
  save(request: { filename: string; data: Blob }): Promise<unknown>;
}

declare global {
  interface Window {
    claude?: { use?: (name: string) => Promise<unknown> };
  }
}

/** Save a file. A hosted page must ask its host. A local page uses a normal download link. */
export async function save_file(filename: string, data: Blob): Promise<"saved" | "declined"> {
  if (window.claude?.use) {
    const downloads = (await window.claude.use("downloads")) as DownloadsCapability | null;
    if (!downloads) throw new Error("This view cannot save files. Open the page in a browser.");
    try {
      await downloads.save({ filename, data });
      return "saved";
    } catch (error) {
      const { code, message } = error as { code?: string; message?: string };
      if (code === "declined") return "declined";
      throw new Error(message ?? "The file could not be saved.");
    }
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(data);
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  return "saved";
}
