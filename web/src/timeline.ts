/**
 * Sourced timeline for the landing page. Every entry needs a date and at least one source.
 * Keep wording neutral and attributed: report what was reported, quote stated reasons,
 * and never state motives as fact. Researched 2026-12-02.
 */
export type Thread = "ghosts" | "ai" | "api";

export const THREADS: Record<Thread, string> = {
  ghosts: "Ghost artists",
  ai: "AI music",
  api: "Spotify's API",
};

export interface Entry {
  date: string; // YYYY, YYYY-MM or YYYY-MM-DD
  thread: Thread;
  title: string;
  text: string;
  sources: { name: string; url: string }[];
}

export const INTRO = `
<p><b class="pfc-c">The ghosts.</b> Since 2016, reporters have found Spotify's mood playlists (sleep, focus, chill, jazz-for-dinner) filling up with
cheap stock music released under invented artist names. One Swedish composer alone has been linked to more than 650 of them.
Spotify refers to the companies behind them as background-music partners, denies creating fake artists, and says listening to that music is low.</p>
<p><b class="ai-c">The machines.</b> Meanwhile AI-generated songs went from a viral novelty in 2023 to more than half of all new uploads on Deezer by mid-2026,
though still only 1–3% of what people actually play. Spotify has removed tens of millions of spam tracks and started labelling AI music,
but mostly relies on the people releasing it to say so.</p>
<p><b class="warn">The closing door.</b> Over the same period Spotify has steadily narrowed what outside developers can see through its API:
its own curated playlists, recommendations, popularity and record labels. Spotify cites security and AI scraping. Whatever the reason,
it is now hard for anyone outside Spotify to check who is really on those playlists, so Ghostwrapped checks from your own data instead.</p>
`;

const MBW = "Music Business Worldwide";

export const TIMELINE: Entry[] = [
  {
    date: "2016-08-31", thread: "ghosts", title: "The first report",
    text: "Music Business Worldwide reports that Spotify paid producers flat fees for tracks released under invented artist names on its own mood playlists, such as Peaceful Piano.",
    sources: [{ name: MBW, url: "https://www.musicbusinessworldwide.com/spotify-is-creating-its-own-recordings-and-putting-them-on-playlists/" }],
  },
  {
    date: "2017-07", thread: "ghosts", title: "“Categorically untrue, full stop”",
    text: "Spotify denies ever creating “fake” artists for its playlists. Days later MBW publishes 50 alleged fake artists with over 520 million streams between them.",
    sources: [{ name: MBW, url: "https://www.musicbusinessworldwide.com/spotify-denies-its-playlisting-fake-artists-so-why-are-all-these-fake-artists-on-its-playlists/" }],
  },
  {
    date: "2022-03", thread: "ghosts", title: "830 names, one label",
    text: "Dagens Nyheter links 830 artist names to Swedish label Firefly Entertainment, with about 20 songwriters behind more than 500 of them. Firefly denies any arrangement affecting playlists.",
    sources: [{ name: `${MBW} (on DN's report)`, url: "https://www.musicbusinessworldwide.com/remember-spotify-fake-artist-theyre-still-going-strong-and-still-attracting-scandal" }],
  },
  {
    date: "2023-03-07", thread: "ghosts", title: "A-P Records becomes Overtone Studios",
    text: "Epidemic Sound's mood-music label renames itself Overtone Studios, “to create mood music for every moment”.",
    sources: [{ name: "Press release", url: "https://prnewswire.com/news-releases/a-p-records-announces-rebranding-to-overtone-studios-bolstering-its-mission-to-create-mood-music-for-every-moment-301764561.html" }],
  },
  {
    date: "2023-04-17", thread: "ai", title: "“Heart on My Sleeve”",
    text: "An AI track imitating Drake and The Weeknd goes viral and is pulled from Apple Music, Deezer, TIDAL and Spotify within days.",
    sources: [{ name: MBW, url: "https://www.musicbusinessworldwide.com/apple-music-deezer-tidal-pull-down-viral-ai-drake-and-the-weeknd-track" }],
  },
  {
    date: "2023-05", thread: "ai", title: "Spotify removes AI songs over fake streams",
    text: "Spotify reportedly removes tens of thousands of tracks made with AI app Boomy over suspected artificial streaming.",
    sources: [{ name: "Engadget (on the FT's report)", url: "https://www.engadget.com/spotify-has-reportedly-removed-tens-of-thousands-of-ai-generated-songs-154144262.html" }],
  },
  {
    date: "2024-03-19", thread: "ghosts", title: "One composer, 656 artists",
    text: "Dagens Nyheter reports that composer Johan Röhr is behind at least 656 artist names and about 15 billion streams, on at least 144 official Spotify playlists, released via Overtone Studios.",
    sources: [{ name: MBW, url: "https://www.musicbusinessworldwide.com/this-secret-composer-is-behind-650-fake-artists-on-spotify-his-music-has-been-streamed-15bn-times-on-the-platform-report" }],
  },
  {
    date: "2024-09-04", thread: "ai", title: "The first AI streaming-fraud charges",
    text: "US prosecutors charge musician Michael Smith with using AI-generated songs and bot listeners to collect over $10 million in royalties.",
    sources: [
      { name: "US Department of Justice", url: "https://www.justice.gov/usao-sdny/pr/north-carolina-musician-charged-music-streaming-fraud-aided-artificial-intelligence" },
      { name: "Fortune", url: "https://fortune.com/2024/09/05/ai-artificial-intelligence-music-fraud-conspiracy-michael-smith-royalties" },
    ],
  },
  {
    date: "2024-11-27", thread: "api", title: "Spotify's playlists go dark to new apps",
    text: "New apps lose access to recommendations, related artists, audio features and Spotify's own algorithmic and editorial playlists. Spotify says it is “creating a more secure platform”. No link to the reporting below has been shown, but the effect is that outside tools can no longer read what is inside Spotify's own playlists.",
    sources: [
      { name: "Spotify for Developers", url: "https://developer.spotify.com/blog/2024-11-27-changes-to-the-web-api" },
      { name: "TechCrunch", url: "https://techcrunch.com/2024/11/27/spotify-cuts-developer-access-to-several-of-its-recommendation-features" },
    ],
  },
  {
    date: "2024-12", thread: "ghosts", title: "“The Ghosts in the Machine”",
    text: "Three weeks later, Liz Pelly reports in Harper's that Spotify has run an internal “Perfect Fit Content” program since 2017, filling mood playlists such as Deep Focus and Ambient Relaxation with tracks from stock-music production partners.",
    sources: [
      { name: "Harper's", url: "https://harpers.org/archive/2025/01/the-ghosts-in-the-machine-liz-pelly-spotify-musicians/" },
      { name: "The Fader", url: "https://www.thefader.com/2024/12/19/report-spotify-is-populating-its-playlists-with-ghost-artists" },
    ],
  },
  {
    date: "2025-01-07", thread: "ghosts", title: "Mood Machine, and Spotify's answer",
    text: "Pelly's book is published. Spotify says its editors pick “what music positively resonates with our users”, that no deal guarantees placement, and that listening to background-music partners has stayed “consistent, and low”.",
    sources: [
      { name: "Simon & Schuster", url: "https://www.simonandschuster.com/books/Mood-Machine/Liz-Pelly/9781668083512" },
      { name: "MIDiA Research (Spotify's statement)", url: "https://www.midiaresearch.com/blog/background-music-is-a-short-term-win-for-dsps-but-it-could-be-a-long-term-problem" },
    ],
  },
  {
    date: "2025-01-24", thread: "ai", title: "10% of uploads are AI",
    text: "Deezer says about 10,000 fully AI-generated tracks, roughly 10% of everything delivered to it, arrive every day.",
    sources: [{ name: MBW, url: "https://www.musicbusinessworldwide.com/10000-ai-tracks-are-uploaded-daily-to-deezer-platform-reveals-as-it-files-two-patents-for-new-ai-detection-tool" }],
  },
  {
    date: "2025-04-15", thread: "api", title: "Full API access: organisations only",
    text: "Spotify tightens who can get full (“extended”) API access. Its documentation now limits it to organisations with at least 250,000 monthly users, which rules out individual developers.",
    sources: [
      { name: "Spotify for Developers", url: "https://developer.spotify.com/blog/2025-04-15-updating-the-criteria-for-web-api-extended-access" },
      { name: "Quota modes", url: "https://developer.spotify.com/documentation/web-api/concepts/quota-modes" },
    ],
  },
  {
    date: "2025-06-20", thread: "ai", title: "Deezer starts labelling AI",
    text: "Deezer begins tagging albums containing fully AI-generated tracks. It says AI music is about 0.5% of streams, and that up to 70% of those streams are fraudulent.",
    sources: [{ name: "Deezer", url: "https://newsroom-deezer.com/2025/06/deezer-launches-worlds-first-ai-tagging-system-for-music-streaming/" }],
  },
  {
    date: "2025-07", thread: "ai", title: "The Velvet Sundown",
    text: "A band with over a million monthly Spotify listeners admits it is a “synthetic music project” made with AI.",
    sources: [
      { name: "Stereogum", url: "https://stereogum.com/2314239/the-velvet-sundown-confirm-their-music-is-ai-generated/news" },
      { name: "Rolling Stone", url: "https://www.rollingstone.com/music/music-features/ai-band-the-velvet-sundown-confirm-ai-1235379354/" },
    ],
  },
  {
    date: "2025-07-21", thread: "ai", title: "AI songs on dead artists' pages",
    text: "404 Media finds an AI-generated song published on the official page of Blaze Foley, who died in 1989. Spotify removes it.",
    sources: [{ name: "404 Media", url: "https://www.404media.co/spotify-publishes-ai-generated-songs-from-dead-artists-without-permission/" }],
  },
  {
    date: "2025-09-25", thread: "ai", title: "Spotify's AI rules",
    text: "Spotify says it removed over 75 million “spammy” tracks in a year, announces a spam filter and an impersonation policy, and backs voluntary AI-disclosure credits.",
    sources: [
      { name: "Spotify", url: "https://newsroom.spotify.com/2025-09-25/spotify-strengthens-ai-protections/" },
      { name: "TechCrunch", url: "https://techcrunch.com/2025/09/25/spotify-updates-ai-policy-to-label-tracks-cut-down-on-spam" },
    ],
  },
  {
    date: "2025-10-16", thread: "ai", title: "Spotify builds its own AI music",
    text: "Spotify announces “artist-first” AI music products with Sony, Universal and Warner, and a generative-AI research lab.",
    sources: [{ name: "Spotify", url: "https://newsroom.spotify.com/2025-10-16/artist-first-ai-music-spotify-collaboration/" }],
  },
  {
    date: "2025-12-22", thread: "api", title: "The big scrape",
    text: "Pirate library Anna's Archive claims to have scraped metadata for 256 million Spotify tracks. Spotify says it disabled the accounts involved and added safeguards.",
    sources: [{ name: "The Register", url: "https://www.theregister.com/2025/12/22/hacktivists_scrape_songs_spotify/" }],
  },
  {
    date: "2026-02-06", thread: "api", title: "Five users, no labels",
    text: "Spotify limits development apps to five users and a Premium owner, removes bulk lookups, and stops returning record labels, popularity and follower counts, citing how “automation and AI have fundamentally altered” the risks of developer access.",
    sources: [
      { name: "Spotify for Developers", url: "https://developer.spotify.com/blog/2026-02-06-update-on-developer-access-and-platform-security" },
      { name: "Changelog", url: "https://developer.spotify.com/documentation/web-api/references/changes/february-2026" },
    ],
  },
  {
    date: "2026-04-16", thread: "ai", title: "AI credits arrive in Spotify",
    text: "Spotify starts showing AI-use credits in song details, in beta and only where the distributor discloses it.",
    sources: [{ name: "Music Ally", url: "https://musically.com/2026/04/17/spotify-roll-out-its-own-ai-transparency-feature-in-beta/" }],
  },
  {
    date: "2026-04-20", thread: "ai", title: "44% of uploads are AI",
    text: "Deezer now receives about 75,000 fully AI-generated tracks a day.",
    sources: [{ name: "TechCrunch", url: "https://techcrunch.com/2026/04/20/deezer-says-44-of-songs-uploaded-to-its-platform-daily-are-ai-generated/" }],
  },
  {
    date: "2026-06-11", thread: "ai", title: "Checking other people's playlists",
    text: "Deezer releases a free tool that scans playlists on Spotify and other services for AI-generated tracks.",
    sources: [{ name: "Deezer", url: "https://newsroom-deezer.com/2026/06/check-ai-generated-music-in-playlists-with-deezer-detector/" }],
  },
  {
    date: "2026-07-21", thread: "ai", title: "More than half",
    text: "Fully AI-generated tracks pass 50% of Deezer's daily uploads (about 90,000 a day), yet make up only 1–3% of streams, many of them fraudulent.",
    sources: [{ name: "Deezer", url: "https://newsroom-deezer.com/2026/07/ai-music-exceeds-50-percent-daily-uploads-deezer/" }],
  },
  {
    date: "2026-08-11", thread: "ai", title: "“AI Persona” badges",
    text: "Spotify announces badges for AI-generated artist identities and says they will be left out of editorial and algorithmic recommendations by default.",
    sources: [{ name: "Spotify", url: "https://newsroom.spotify.com/2026-08-11/ai-persona-badges-transparency/" }],
  },
  {
    date: "2026-10-06", thread: "ai", title: "18 months for AI streaming fraud",
    text: "Michael Smith is sentenced to 18 months in prison and ordered to forfeit about $8.1 million.",
    sources: [{ name: MBW, url: "https://www.musicbusinessworldwide.com/man-behind-8m-ai-song-and-bot-streaming-fraud-is-sentenced-to-18-months-in-prison/" }],
  },
];
