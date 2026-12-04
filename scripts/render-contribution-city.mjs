import { readFile, writeFile } from "node:fs/promises";

const username = process.argv[2] || process.env.GITHUB_REPOSITORY_OWNER;
const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
if (!username || !token) {
  throw new Error("Provide a GitHub username and GITHUB_TOKEN or GH_TOKEN.");
}

const source = await readFile(
  new URL("../profile-3d-contrib/profile-city-source.svg", import.meta.url),
  "utf8",
);

// The pinned upstream generator emits the calendar as the first root group.
// Keep its real daily geometry and discard the separate radar and pie charts.
function extractCalendar(svg) {
  const tags = /<\/?g(?=[\s>])[^>]*>/g;
  let start;
  let depth = 0;
  for (const match of svg.matchAll(tags)) {
    if (start === undefined) start = match.index;
    depth += match[0].startsWith("</") ? -1 : 1;
    if (depth === 0) {
      const calendar = svg.slice(start, match.index + match[0].length);
      if (!calendar.includes('class="cont-top-')) break;
      return calendar;
    }
  }
  throw new Error("Could not find the upstream contribution calendar.");
}

// Make the buildings taller without changing the position of their bases.
// Both vertical faces grow by the same factor; quiet days remain flat tiles.
const calendar = extractCalendar(source).replace(
  /<g transform="translate\(([-\d.]+) ([-\d.]+)\)">([\s\S]*?)<\/g>/g,
  (building, x, y, faces) => {
    const left = faces.match(/<rect[^>]*class="cont-left-[1-4]"[^>]*>/)?.[0];
    if (!left) return building;
    const height = Number(left.match(/height="([\d.]+)"/)[1]);
    const scaleY = Number(left.match(/scale\([\d.]+ ([\d.]+)\)/)[1]);
    const factor = 2.6;
    const top = (Number(y) - height * scaleY * (factor - 1)).toFixed(2);
    const tallerFaces = faces.replace(/<rect[^>]*class="cont-(?:left|right)-[1-4]"[^>]*>/g,
      (face) => face.replace(/height="([\d.]+)"/, (_, value) =>
        `height="${(Number(value) * factor).toFixed(2)}"`));
    return `<g transform="translate(${x} ${top})">${tallerFaces}</g>`;
  },
);
const colors = source.match(/<style>([\s\S]*?)<\/style>/)?.[1];
if (!colors) throw new Error("The upstream calendar has no color definitions.");

async function queryGitHub(query) {
  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "github-contribution-city",
    },
    body: JSON.stringify({ query, variables: { login: username } }),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) {
    throw new Error(`GitHub contribution stats request failed: HTTP ${response.status}.`);
  }
  const result = await response.json();
  if (result.errors?.length) {
    throw new Error(result.errors.map(({ message }) => message).join("; "));
  }
  if (!result.data?.user) throw new Error(`No GitHub user found for ${username}.`);
  return result.data.user;
}

// Read the stats from GitHub rather than estimating counts from bar heights.
const user = await queryGitHub(`query($login: String!) {
      user(login: $login) {
        contributionsCollection {
          startedAt
          endedAt
          contributionCalendar {
            totalContributions
            weeks {
              contributionDays { date contributionCount }
            }
          }
        }
      }
    }`);
const collection = user.contributionsCollection;
const stats = collection?.contributionCalendar;
if (!stats) throw new Error(`No contribution calendar found for ${username}.`);

const days = stats.weeks.flatMap(({ contributionDays }) => contributionDays);
if (!days.length) throw new Error("GitHub returned an empty contribution calendar.");
if (days.some(({ contributionCount }) => !Number.isSafeInteger(contributionCount) || contributionCount < 0)) {
  throw new Error("GitHub returned an invalid daily contribution count.");
}
if (days.some(({ date }) => !/^\d{4}-\d{2}-\d{2}$/.test(date))) {
  throw new Error("GitHub returned an invalid contribution date.");
}
const dailyTotal = days.reduce((sum, { contributionCount }) => sum + contributionCount, 0);
const activeDays = days.filter(({ contributionCount }) => contributionCount > 0).length;
const busiestDay = Math.max(0, ...days.map(({ contributionCount }) => contributionCount));
const sourceTotal = Number(source.match(/<text\b[^>]*class="fill-strong"[^>]*>([^<]+)<\/text>/)?.[1].replace(/[,\s]/g, ""));
const sourceDays = (calendar.match(/class="cont-top-[0-4]"/g) || []).length;
const sourceActiveDays = (calendar.match(/class="cont-top-[1-4]"/g) || []).length;
if (dailyTotal !== stats.totalContributions) {
  throw new Error("The sum of daily contributions does not match GitHub's calendar total.");
}
if (sourceTotal !== dailyTotal || sourceDays !== days.length || sourceActiveDays !== activeDays) {
  throw new Error("The city geometry and contribution stats do not match. Rerun the workflow to refresh both.");
}
const sourcePeriod = source.match(/(\d{4}-\d{2}-\d{2}) \/ (\d{4}-\d{2}-\d{2})/);
if (!sourcePeriod || sourcePeriod[1] !== days[0].date || sourcePeriod[2] !== days.at(-1).date) {
  throw new Error("The city and hover labels cover different dates. Rerun the workflow to refresh both.");
}

// Fetch real commit totals separately: contribution counts also include PRs,
// issues, reviews, and other activity. Batch days without listing repositories.
const dailyCommits = new Map(days.map(({ date }) => [date, { count: 0, restricted: false }]));
const contributedDays = days.filter(({ contributionCount }) => contributionCount > 0);
for (let offset = 0; offset < contributedDays.length; offset += 25) {
  const batch = contributedDays.slice(offset, offset + 25);
  const fields = batch.map(({ date }, index) => `
    day${index}: contributionsCollection(from: "${date}T00:00:00Z", to: "${date}T23:59:59Z") {
      totalCommitContributions
      hasAnyRestrictedContributions
    }`).join("\n");
  const commits = await queryGitHub(`query($login: String!) { user(login: $login) { ${fields} } }`);
  batch.forEach(({ date, contributionCount }, index) => {
    const count = commits[`day${index}`]?.totalCommitContributions;
    if (!Number.isSafeInteger(count) || count < 0 || count > contributionCount) {
      throw new Error(`The daily commit count does not match the calendar for ${date}.`);
    }
    dailyCommits.set(date, {
      count,
      restricted: commits[`day${index}`].hasAnyRestrictedContributions,
    });
  });
}
const total = new Intl.NumberFormat("en-US").format(dailyTotal);
const formatDate = (date) =>
  new Date(date).toLocaleDateString("en-US", {
    month: "short",
    day: "2-digit",
    year: "numeric",
    timeZone: "UTC",
  }).toUpperCase();
const period = `${formatDate(collection.startedAt)} — ${formatDate(collection.endedAt)}`;
const escapeXml = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;",
})[char]);
const safeUsername = escapeXml(username);

let labeledDays = 0;
const interactiveCalendar = calendar.replace(
  /<g transform="translate\(([-\d.]+) ([-\d.]+)\)">([\s\S]*?)<\/g>/g,
  (building, x, y, faces) => {
    const day = days[labeledDays++];
    if (!day) throw new Error("A city building has no matching contribution day.");
    const commits = dailyCommits.get(day.date);
    const commitLabel = `${commits.count}${commits.restricted ? " visible" : ""} commit${commits.count === 1 ? "" : "s"}`;
    const contributionLabel = `${day.contributionCount} contribution${day.contributionCount === 1 ? "" : "s"}`;
    const label = escapeXml(`${formatDate(day.date)} · ${commitLabel} · ${contributionLabel}`);
    // Counteract the scene transform to display a stable readout in the header.
    const readoutX = ((660 - 32) / 0.98 - Number(x)).toFixed(4);
    const readoutY = ((193 - 132) / 0.55 - Number(y)).toFixed(4);
    return `<g id="day-${day.date}" class="contribution-day" transform="translate(${x} ${y})" data-date="${day.date}" data-commits="${commits.count}" data-contributions="${day.contributionCount}" tabindex="0" role="img" aria-label="${label}"><title>${label}</title>${faces}<g class="day-readout" transform="translate(${readoutX} ${readoutY}) scale(${1 / 0.98} ${1 / 0.55})" pointer-events="none" aria-hidden="true"><rect x="-12" y="-23" width="588" height="36" rx="8" fill="#0a2c36" stroke="#78ccbd" stroke-opacity="0.6"/><text x="0" y="0" class="primary" font-size="16">${label}</text></g></g>`;
  },
);
if (labeledDays !== days.length) throw new Error("Some contribution days have no hover label.");

function renderCard(isInteractive) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="640" viewBox="0 0 1280 640" ${isInteractive ? 'style="max-width:100%;height:auto" role="group"' : 'role="img"'} aria-labelledby="city-title city-description">
  <title id="city-title">${safeUsername}'s contribution city</title>
  <desc id="city-description">${total} contributions during ${period}, ${activeDays} active days, and ${busiestDay} contributions on the busiest day. Each building represents a day of real GitHub activity.</desc>
  <metadata>City geometry generated by yoshi389111/github-profile-3d-contrib, MIT, copyright 2021 SATO, Yoshiyuki.</metadata>
  <defs>
    <linearGradient id="card-background" x1="0" y1="1" x2="1" y2="0">
      <stop stop-color="#041f29"/>
      <stop offset="0.55" stop-color="#07363c"/>
      <stop offset="1" stop-color="#0b4a49"/>
    </linearGradient>
    <radialGradient id="ambient-light" cx="0.7" cy="0.1" r="0.85">
      <stop stop-color="#52f1ce" stop-opacity="0.1"/>
      <stop offset="1" stop-color="#52f1ce" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="card-border" x1="0" y1="0" x2="1" y2="1">
      <stop stop-color="#60d4bd" stop-opacity="0.75"/>
      <stop offset="0.5" stop-color="#37b5a5" stop-opacity="0.5"/>
      <stop offset="1" stop-color="#2c7d7c" stop-opacity="0.8"/>
    </linearGradient>
    <filter id="city-depth" x="-5%" y="-10%" width="110%" height="125%">
      <feDropShadow dx="0" dy="9" stdDeviation="5" flood-color="#000b13" flood-opacity="0.65"/>
    </filter>
    <clipPath id="card-clip"><rect x="1" y="1" width="1278" height="638" rx="24"/></clipPath>
  </defs>
  <style>
    ${colors}
    text { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; }
    .mono { font-family: "Cascadia Code", Consolas, "Liberation Mono", monospace; }
    .primary { fill: #edfff9; }
    .muted { fill: #b1dcd2; }
    .quiet { fill: #7fb9af; }
    .cont-top-0 { stroke: #8dc6c9; stroke-width: 0.65; stroke-opacity: 0.55; }
    .cont-left-0, .cont-right-0 { stroke: #56888d; stroke-width: 0.45; stroke-opacity: 0.35; }
    ${isInteractive ? `.contribution-day { cursor: help; outline: none; }
    .day-readout { display: none; pointer-events: none; }
    .contribution-day:hover > .day-readout { display: inline; }
    svg:not(:has(.contribution-day:hover)) .contribution-day:focus > .day-readout { display: inline; }
    .contribution-day:hover > rect { stroke: #d2fff2; stroke-width: 1; stroke-opacity: 1; }
    svg:not(:has(.contribution-day:hover)) .contribution-day:focus > rect { stroke: #d2fff2; stroke-width: 1; stroke-opacity: 1; }` : ""}
  </style>
  <g clip-path="url(#card-clip)">
    <rect x="1" y="1" width="1278" height="638" rx="24" fill="url(#card-background)"/>
    <rect x="1" y="1" width="1278" height="638" rx="24" fill="url(#ambient-light)"/>
    ${isInteractive ? '<text x="660" y="193" class="quiet" font-size="14">Hover a building for its date, commits and contributions</text>' : ""}
    <g transform="translate(32 132) scale(0.98 0.55)" filter="url(#city-depth)">${isInteractive ? interactiveCalendar : calendar}</g>
    <text x="54" y="53" class="mono muted" font-size="17" letter-spacing="2.6">CONTRIBUTION CITY</text>
    <text x="50" y="131" class="primary" font-size="76" font-weight="700" letter-spacing="-2">${total}</text>
    <text x="54" y="167" class="muted" font-size="21">contributions in this period</text>
    <text x="54" y="194" class="mono muted" font-size="15">${period}</text>
    <path d="M600 76V167M906 76V167" stroke="#9cf5df" stroke-opacity="0.22"/>
    <text x="660" y="123" class="primary" font-size="48" font-weight="600">${activeDays}</text>
    <text x="660" y="156" class="muted" font-size="20">active days</text>
    <text x="966" y="123" class="primary" font-size="48" font-weight="600">${busiestDay}</text>
    <text x="966" y="156" class="muted" font-size="20">busiest day</text>
    <circle cx="58" cy="604" r="4" fill="#85f5d9"/>
    <text x="73" y="609" class="mono muted" font-size="16">@${safeUsername}</text>
    <text x="320" y="609" class="quiet" font-size="14">3D view · github-profile-3d-contrib</text>
    <text x="1226" y="609" text-anchor="end" class="mono quiet" font-size="13" letter-spacing="1">ONE BUILDING · ONE DAY</text>
  </g>
  <rect x="1" y="1" width="1278" height="638" rx="24" fill="none" stroke="url(#card-border)" stroke-width="2"/>
</svg>
`.replace(/[ \t]+$/gm, "");
}

await writeFile(new URL("../profile-3d-contrib/profile-city.svg", import.meta.url), renderCard(false));
await writeFile(new URL("../profile-3d-contrib/profile-city-interactive.svg", import.meta.url), renderCard(true));
console.log(`Built contribution city for ${username}: ${total} contributions, ${activeDays} active days.`);
