import { toast } from "sonner";

/** User-visible feedback. Use this instead of importing `sonner` directly. */
export const notify = {
  /** Auto-dismisses after ~3 s. */
  success: (message: string) => toast.success(message, { duration: 3000 }),
  info: (message: string) => toast(message, { duration: 4000 }),
  /** Same `id` replaces the previous toast. */
  error: (message: string, opts?: { id?: string | number; duration?: number }) =>
    toast.error(message, { duration: opts?.duration ?? 8000, id: opts?.id }),
  dismiss: (id?: string | number) => toast.dismiss(id),
};
