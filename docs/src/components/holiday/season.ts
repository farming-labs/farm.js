// The holiday look's only switch. Outside these dates nothing below is downloaded or drawn.
const FIRST_DAY = [12, 1] as const;
const LAST_DAY = [1, 6] as const;

/** Whether `date` is in the season, on the visitor's own calendar. The season spans New Year. */
export function isHolidaySeason(date: Date): boolean {
  const day = (date.getMonth() + 1) * 100 + date.getDate();
  return day >= FIRST_DAY[0] * 100 + FIRST_DAY[1] || day <= LAST_DAY[0] * 100 + LAST_DAY[1];
}

/** `?holiday=on` previews the look out of season; `?holiday=off` hides it in season. */
export function holidayEnabled(search: string, date: Date): boolean {
  const forced = new URLSearchParams(search).get("holiday");
  if (forced === "on") return true;
  if (forced === "off") return false;
  return isHolidaySeason(date);
}
