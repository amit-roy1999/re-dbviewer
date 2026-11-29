import { describe, expect, it } from "vitest";
import { describeSchedule, formatRelative } from "@/lib/scheduleText";

describe("scheduleText", () => {
  it("describes schedules", () => {
    expect(describeSchedule({ type: "interval", minutes: 15 })).toBe("Every 15 min");
    expect(describeSchedule({ type: "interval", minutes: 120 })).toBe("Every 2 h");
    expect(describeSchedule({ type: "daily", at: "02:00" })).toBe("Daily 02:00");
    expect(describeSchedule({ type: "weekly", days: [3, 0], at: "07:30" })).toBe("Mon, Thu 07:30");
  });
  it("formats relative times", () => {
    const now = 1_000_000_000;
    expect(formatRelative(now + 10_000, now)).toBe("just now");
    expect(formatRelative(now + 5 * 60_000, now)).toBe("in 5 min");
    expect(formatRelative(now - 3 * 60_000, now)).toBe("3 min ago");
    expect(formatRelative(now - 3 * 3_600_000, now)).toBe("3 h ago");
    expect(formatRelative(now + 2 * 86_400_000, now)).toBe("in 2 d");
  });
});
