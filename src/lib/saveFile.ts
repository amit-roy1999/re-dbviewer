import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";

type Base = { defaultName: string; extensions: string[] };

const pick = ({ defaultName, extensions }: Base) =>
  save({ defaultPath: defaultName, filters: [{ name: extensions[0].toUpperCase(), extensions }] });

/** Shows a save dialog and writes text. Returns the path, or null when cancelled. */
export async function saveTextFile(o: Base & { contents: string }): Promise<string | null> {
  const path = await pick(o);
  if (!path) return null;
  await invoke("write_text_file", { path, contents: o.contents });
  return path;
}

/** Shows a save dialog and writes bytes. Returns the path, or null when cancelled. */
export async function saveBytesFile(o: Base & { bytes: ArrayBuffer | Uint8Array }): Promise<string | null> {
  const path = await pick(o);
  if (!path) return null;
  await invoke("write_bytes_file", { path, bytes: Array.from(new Uint8Array(o.bytes)) });
  return path;
}
