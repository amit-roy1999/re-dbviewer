import { toast } from "sonner";

/** User-visible feedback. Use this instead of importing `sonner` directly. */
export const notify = {
  /** Auto-dismisses after ~3 s. */
  success: (message: string) => toast.success(message, { duration: 3000 }),
  info: (message: string) => toast(message, { duration: 4000 }),
  /** Stays until dismissed so errors are never missed. */
  error: (message: string) => toast.error(message, { duration: Infinity }),
};
