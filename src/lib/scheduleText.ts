import type { Schedule } from "@/lib/schedulerApi";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function describeSchedule(s: Schedule): string {
  switch (s.type) {
    case "interval":
      return s.minutes % 60 === 0 && s.minutes >= 60
        ? `Every ${s.minutes / 60} h`
        : `Every ${s.minutes} min`;
    case "daily":
      return `Daily ${s.at}`;
    case "weekly":
      return `${[...s.days].sort((a, b) => a - b).map((d) => DAYS[d] ?? "?").join(", ")} ${s.at}`;
  }
}

/** "in 5 min" / "3 min ago" / "just now"; coarse on purpose. */
export function formatRelative(ms: number, now: number): string {
  const diff = ms - now;
  const abs = Math.abs(diff);
  if (abs < 45_000) return "just now";
  const min = Math.round(abs / 60_000);
  const text =
    min < 60 ? `${min} min` : min < 1440 ? `${Math.round(min / 60)} h` : `${Math.round(min / 1440)} d`;
  return diff > 0 ? `in ${text}` : `${text} ago`;
}
