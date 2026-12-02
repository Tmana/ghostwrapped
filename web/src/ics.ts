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
