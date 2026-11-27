import { invoke } from "@tauri-apps/api/core";

/** Reads a file as raw bytes (50 MB cap). The backend answers with a binary IPC response. */
export const readBytesFile = (path: string) => invoke<ArrayBuffer>("read_bytes_file", { path });

export const readTextFile = (path: string) => invoke<string>("read_text_file", { path });
