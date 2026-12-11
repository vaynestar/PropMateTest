/**
 * `Facility.operation_days` is a free-text column, and it holds two formats.
 *
 * The admin form writes Monday-first numbers - "1,2,3,4,5,6,7" - and every
 * reader parsed it with `Number(d.trim())`. But four facilities on the demo
 * property (Badminton Court 1, Olympic Swimming Pool, Sky Gym & Fitness
 * Center, Grand Ballroom) hold day NAMES: "Mon,Tue,Wed,Thu,Fri,Sat,Sun".
 * `Number("Mon")` is NaN, so every one of those readers saw a facility that
 * was open on no day at all. What that cost:
 *
 *   - `nextOpenDates` scanned the calendar for a day in an empty set, inside
 *     `while (out.length < count)`. It never found one and never stopped, so
 *     opening one of those four froze the tab - the hang the resident panel
 *     showed on Facilities, and the same hang that had been stalling the
 *     screenshot harness on this dialog.
 *   - `checkFacilityRules` refused every booking on them as "closed", on the
 *     server, so even a request that got past the form could not succeed.
 *   - the card read "Closed" under a facility open every day.
 *
 * One parser now, used by both booking forms, the server rules and the admin
 * list, so the two formats cannot disagree again. Writes are normalised to
 * numbers so no new row arrives in the name format.
 */

const NAME_TO_DAY: Record<string, number> = {
  mon: 1, monday: 1,
  tue: 2, tues: 2, tuesday: 2,
  wed: 3, weds: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5,
  sat: 6, saturday: 6,
  sun: 7, sunday: 7,
};

/** Monday-first day numbers a facility is open on, sorted, de-duplicated. */
export function parseOperationDays(raw: string | null | undefined): number[] {
  if (!raw) return [];
  const out = new Set<number>();
  for (const part of String(raw).split(",")) {
    const token = part.trim();
    if (!token) continue;
    const n = Number(token);
    if (Number.isInteger(n) && n >= 1 && n <= 7) {
      out.add(n);
      continue;
    }
    const named = NAME_TO_DAY[token.toLowerCase()];
    if (named) out.add(named);
  }
  return Array.from(out).sort((a, b) => a - b);
}

/** The canonical stored form. Used on every write. */
export function normaliseOperationDays(raw: string | null | undefined): string {
  const days = parseOperationDays(raw);
  return days.length ? days.join(",") : "1,2,3,4,5,6,7";
}

const SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** "1,2,3,4,5,6,7" -> "Every day"; "1,2,3,4,5" -> "Mon – Fri"; else "Mon, Wed, Fri". */
export function operationDaysLabel(raw: string | null | undefined): string {
  const days = parseOperationDays(raw);
  if (days.length === 7) return "Every day";
  if (days.length === 0) return "Closed";
  const contiguous = days.every((d, i) => i === 0 || d === days[i - 1] + 1);
  if (contiguous && days.length > 2) return `${SHORT[days[0] - 1]} – ${SHORT[days[days.length - 1] - 1]}`;
  return days.map((d) => SHORT[d - 1]).join(", ");
}
