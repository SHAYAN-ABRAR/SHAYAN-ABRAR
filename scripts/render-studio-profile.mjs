import { mkdir, writeFile } from "node:fs/promises";

const username = process.argv[2] || process.env.GITHUB_REPOSITORY_OWNER;
const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
if (!username || !token) throw new Error("Provide a GitHub username and GITHUB_TOKEN or GH_TOKEN.");

const escapeXml = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;",
})[char]);
const number = (value) => new Intl.NumberFormat("en-US").format(value);
const safeUsername = escapeXml(username);

// All profile metrics use public repositories owned by this account.
const query = `query($login: String!, $after: String) {
  user(login: $login) {
    avatarUrl(size: 160)
    followers { totalCount }
    repositories(first: 100, after: $after, privacy: PUBLIC, ownerAffiliations: [OWNER], orderBy: {field: NAME, direction: ASC}) {
      totalCount
      nodes { name isFork stargazerCount forkCount primaryLanguage { name color } }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;
const repositories = [];
let profile;
let after = null;
do {
  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "studio-profile-readme",
    },
    body: JSON.stringify({ query, variables: { login: username, after } }),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error(`GitHub profile request failed: HTTP ${response.status}.`);
  const result = await response.json();
  if (result.errors?.length) throw new Error(result.errors.map(({ message }) => message).join("; "));
  const user = result.data?.user;
  if (!user) throw new Error(`GitHub profile ${username} was not found.`);
  profile ??= user;
  repositories.push(...user.repositories.nodes);
  const page = user.repositories.pageInfo;
  if (page.hasNextPage && (!page.endCursor || page.endCursor === after)) {
    throw new Error("GitHub did not return a usable repository cursor.");
  }
  after = page.hasNextPage ? page.endCursor : null;
} while (after);
if (repositories.length !== profile.repositories.totalCount) {
  throw new Error("The public repository count changed during generation. Rerun the workflow.");
}
const stars = repositories.reduce((sum, repo) => sum + repo.stargazerCount, 0);
const forks = repositories.reduce((sum, repo) => sum + repo.forkCount, 0);

const languageCounts = new Map();
for (const repo of repositories) {
  if (repo.isFork || !repo.primaryLanguage) continue;
  const { name, color } = repo.primaryLanguage;
  const language = languageCounts.get(name) || { name, color: color || "#8b949e", count: 0 };
  language.count++;
  languageCounts.set(name, language);
}
const sortedLanguages = [...languageCounts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
const topLanguages = sortedLanguages.slice(0, 5);
const remainingLanguages = sortedLanguages.slice(5);
if (remainingLanguages.length) {
  topLanguages.push({ name: "Other", color: "#6e7681", count: remainingLanguages.reduce((sum, language) => sum + language.count, 0) });
}
const typedRepositories = sortedLanguages.reduce((sum, language) => sum + language.count, 0);

let avatar = "";
try {
  const response = await fetch(profile.avatarUrl, { signal: AbortSignal.timeout(15000) });
  if (response.ok && response.headers.get("content-type")?.startsWith("image/")) {
    const mime = response.headers.get("content-type").split(";")[0];
    avatar = `data:${mime};base64,${Buffer.from(await response.arrayBuffer()).toString("base64")}`;
  }
} catch {
  // The identity card remains useful if the avatar service is unavailable.
}

const styles = `
  text { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; }
  .mono { font-family: "Cascadia Code", Consolas, "Liberation Mono", monospace; }
  .primary { fill: #e6edf3; }
  .muted { fill: #8b949e; }
  .accent { fill: #58a6ff; }
`;
function card(height, title, description, content, definitions = "") {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="${height}" viewBox="0 0 1280 ${height}" role="img" aria-labelledby="title description">
<title id="title">${escapeXml(title)}</title>
<desc id="description">${escapeXml(description)}</desc>
<defs>${definitions}</defs>
<style>${styles}</style>
<rect x="1" y="1" width="1278" height="${height - 2}" rx="22" fill="#0d1117" stroke="#30363d" stroke-width="2"/>
${content}
</svg>
`.replace(/[ \t]+$/gm, "");
}

const hero = card(304, "Shayan Abrar — Machine Learning & AI Enthusiast", "Shayan Abrar, machine learning and AI enthusiast. Python, LLMs, deep learning, computer vision, and research.", `
  <rect x="1" y="1" width="1278" height="302" rx="22" fill="url(#hero-light)"/>
  <path d="M1 53H1279" stroke="#30363d"/>
  <circle cx="29" cy="27" r="5" fill="#ff5f57"/><circle cx="48" cy="27" r="5" fill="#febc2e"/><circle cx="67" cy="27" r="5" fill="#28c840"/>
  <text x="99" y="32" class="mono muted" font-size="14">${safeUsername} / README.md</text>
  <text x="1234" y="32" text-anchor="end" class="mono accent" font-size="13" letter-spacing="2">STUDIO</text>
  <circle cx="113" cy="151" r="62" fill="#111b2a" stroke="#31567f" stroke-width="2"/>
  ${avatar ? `<image href="${avatar}" x="57" y="95" width="112" height="112" clip-path="url(#avatar-clip)"/>` : '<text x="113" y="169" text-anchor="middle" class="accent" font-size="43" font-weight="700">SA</text>'}
  <text x="214" y="105" class="mono accent" font-size="16" letter-spacing="1.5">@${safeUsername}</text>
  <text x="210" y="168" class="primary" font-size="54" font-weight="700" letter-spacing="-1.5">Shayan Abrar</text>
  <text x="214" y="207" class="muted" font-size="25">Machine Learning &amp; AI Enthusiast</text>
  <rect x="971" y="101" width="252" height="96" rx="14" fill="#101c2d" stroke="#26466d"/>
  <text x="1097" y="141" text-anchor="middle" class="accent mono" font-size="21" font-weight="600">BUILD. LEARN.</text>
  <text x="1097" y="172" text-anchor="middle" class="primary mono" font-size="21" font-weight="600">RESEARCH. REPEAT.</text>
  ${[
    { label: "Python", x: 54, width: 116 },
    { label: "Machine Learning", x: 184, width: 226 },
    { label: "LLMs", x: 424, width: 110 },
    { label: "Computer Vision", x: 548, width: 214 },
    { label: "Research", x: 776, width: 140 },
  ].map(({ label, x, width }) => `<rect x="${x}" y="245" width="${width}" height="32" rx="16" fill="#101925" stroke="#274260"/><text x="${x + width / 2}" y="266" text-anchor="middle" class="primary" font-size="15">${label}</text>`).join("\n")}
`, `<linearGradient id="hero-light" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#58a6ff" stop-opacity="0.1"/><stop offset="0.55" stop-color="#58a6ff" stop-opacity="0"/><stop offset="1" stop-color="#58a6ff" stop-opacity="0.06"/></linearGradient><clipPath id="avatar-clip"><circle cx="113" cy="151" r="56"/></clipPath>`);

const metrics = [
  { label: "PUBLIC REPOSITORIES", value: repositories.length },
  { label: "REPOSITORY STARS", value: stars },
  { label: "REPOSITORY FORKS", value: forks },
  { label: "FOLLOWERS", value: profile.followers.totalCount },
];
const stats = card(218, `${username}'s public GitHub profile stats`, metrics.map(({ label, value }) => `${label}: ${number(value)}`).join(". "), `
  <text x="40" y="35" class="mono muted" font-size="14" letter-spacing="2">PUBLIC PROFILE / CURRENT TOTALS</text>
  ${metrics.map(({ label, value }, index) => `<text x="${40 + index * 316}" y="111" class="${index === 1 ? "accent" : "primary"}" font-size="52" font-weight="700">${number(value)}</text><text x="${40 + index * 316}" y="145" class="mono muted" font-size="13" letter-spacing="1.3">${label}</text>${index < 3 ? `<path d="M${329 + index * 316} 65V151" stroke="#30363d"/>` : ""}`).join("\n")}
  <text x="40" y="191" class="muted" font-size="14">Stars and forks are summed across public repositories owned by @${safeUsername}.</text>
`);

let barX = 42;
const segments = topLanguages.map(({ color, count }) => {
  const width = typedRepositories ? 1196 * count / typedRepositories : 0;
  const segment = `<rect x="${barX.toFixed(3)}" y="91" width="${width.toFixed(3)}" height="18" fill="${escapeXml(color)}"/>`;
  barX += width;
  return segment;
}).join("\n");
const languages = card(326, `${username}'s public project languages`, `Primary languages across ${typedRepositories} non-fork public repositories. ${topLanguages.map(({ name, count }) => `${name}: ${count}`).join(". ")}`, `
  <text x="42" y="43" class="primary" font-size="25" font-weight="600">Languages across my projects</text>
  <text x="42" y="70" class="muted" font-size="15">Primary language of each non-fork public repository</text>
  <g clip-path="url(#language-bar)">${segments}</g>
  ${topLanguages.map(({ name, color, count }, index) => {
    const x = index % 2 === 0 ? 42 : 682;
    const y = 155 + Math.floor(index / 2) * 49;
    return `<circle cx="${x + 7}" cy="${y - 6}" r="6" fill="${escapeXml(color)}"/><text x="${x + 26}" y="${y}" class="primary" font-size="20">${escapeXml(name)}</text><text x="${x + 522}" y="${y}" text-anchor="end" class="muted mono" font-size="16">${count} ${count === 1 ? "repo" : "repos"}</text>`;
  }).join("\n")}
  ${typedRepositories ? "" : '<text x="42" y="160" class="muted" font-size="20">No primary languages have been reported for these repositories yet.</text>'}
  <text x="42" y="302" class="muted" font-size="14">Based on ${typedRepositories} repositories with a detected language. Forks are excluded.</text>
`, '<clipPath id="language-bar"><rect x="42" y="91" width="1196" height="18" rx="9"/></clipPath>');

const output = new URL("../assets/studio/", import.meta.url);
await mkdir(output, { recursive: true });
await writeFile(new URL("hero.svg", output), hero);
await writeFile(new URL("stats.svg", output), stats);
await writeFile(new URL("languages.svg", output), languages);
console.log(`Built Studio-style cards for ${username}: ${repositories.length} public repos, ${stars} stars, ${forks} forks, and ${typedRepositories} repositories with primary languages.`);
