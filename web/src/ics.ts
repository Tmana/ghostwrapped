/** Calendar reminder for when the Spotify export should be ready. */
export function reminderIcs(days: number, appUrl: string): Blob {
  const d = new Date(Date.now() + days * 86400_000);
  const ymd = d.toISOString().slice(0, 10).replaceAll("-", "");
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
  const ics = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//ghostwrapped//EN", "BEGIN:VEVENT",
    `UID:${stamp}-${days}@ghostwrapped`, `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${ymd}`, "SUMMARY:Check email for your Spotify data export",
    `DESCRIPTION:Download the zip from Spotify's email (links expire after 14 days) and drop it into Ghostwrapped: ${appUrl}`,
    "END:VEVENT", "END:VCALENDAR",
  ].join("\r\n");
  return new Blob([ics], { type: "text/calendar" });
}

const REMINDER_TITLE = "Check email for your Spotify data export";
const reminderDetails = (appUrl: string) =>
  `Download the zip from Spotify's email (links expire after 14 days) and drop it into Ghostwrapped: ${appUrl}`;

/** Google Calendar "add event" link for an all-day reminder `days` from now. */
export function googleCalendarUrl(days: number, appUrl: string): string {
  const ymd = (d: Date) => d.toISOString().slice(0, 10).replaceAll("-", "");
  const start = new Date(Date.now() + days * 86400_000);
  const end = new Date(start.getTime() + 86400_000);
  const q = new URLSearchParams({
    action: "TEMPLATE", text: REMINDER_TITLE, dates: `${ymd(start)}/${ymd(end)}`, details: reminderDetails(appUrl),
  });
  return `https://calendar.google.com/calendar/render?${q}`;
}
