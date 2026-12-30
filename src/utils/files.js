// The lane PC can be reached two ways: over Tailscale from anywhere, or directly on the office network.
const TAILSCALE = {
  files: 'https://stancebeam.tail784deb.ts.net',
  summary: 'https://stancebeam.tail784deb.ts.net:8443',
};
const OFFICE = { files: 'http://192.168.1.86:6060', summary: 'http://192.168.1.86:8091' };

export let SERVER;
// Session summaries for any period (session-summary service on the lane PC).
export let REPORT_API;
export let LAST_PLAYED_API;

function setAddress({ files, summary }) {
  SERVER = files;
  REPORT_API = `${summary}/api/summary`;
  LAST_PLAYED_API = `${summary}/api/last-played`;
}
setAddress(TAILSCALE);

// Use whichever address answers first. Call before rendering the app. The wait is long because
// Chrome may hold the request until the viewer allows local network access.
export async function connectToLanePC() {
  const check = async (address) => {
    const resp = await fetch(`${address.files}/`, { signal: AbortSignal.timeout(30000) });
    if (!resp.ok || !(await resp.text()).includes('Index of')) throw new Error('Not the lane PC');
    return address;
  };
  try {
    setAddress(await Promise.any([check(TAILSCALE), check(OFFICE)]));
  } catch {
    // Neither answered: keep the Tailscale address, and the app shows its usual error.
  }
}

export const EXT_MAP = {
  image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'ico', 'tiff'],
  video: ['mp4', 'avi', 'mkv', 'mov', 'webm', 'flv', 'wmv', 'm4v'],
  audio: ['mp3', 'wav', 'ogg', 'flac', 'aac', 'm4a'],
  doc: ['pdf', 'txt', 'csv', 'json', 'xml', 'log', 'md', 'yaml', 'yml'],
  code: ['py', 'js', 'html', 'css', 'sh', 'bash', 'sql', 'java', 'cpp', 'c', 'go', 'rs'],
  archive: ['zip', 'tar', 'gz', 'bz2', 'rar', '7z', 'xz'],
};

export function getExt(name) {
  const parts = name.split('.');
  return parts.length > 1 ? parts.pop().toLowerCase() : '';
}

export function getFileType(name) {
  const ext = getExt(name);
  for (const [type, exts] of Object.entries(EXT_MAP)) {
    if (exts.includes(ext)) return type;
  }
  return 'other';
}

const MONTHS = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

// Turn an autoindex date ("24-Nov-2026", "07:59[:12]") into a sortable epoch ms.
export function parseListingDate(dmy, hms) {
  const m = dmy.match(/(\d{1,2})-([A-Za-z]{3})-(\d{4})/);
  if (!m) return NaN;
  const day = parseInt(m[1], 10);
  const month = MONTHS[m[2].toLowerCase()];
  const year = parseInt(m[3], 10);
  if (month === undefined) return NaN;
  const [hh = 0, mm = 0, ss = 0] = (hms || '').split(':').map((v) => parseInt(v, 10) || 0);
  return Date.UTC(year, month, day, hh, mm, ss);
}

// Listing timestamps are UTC; render them in IST (Asia/Kolkata, UTC+5:30).
export function formatIST(ts) {
  if (isNaN(ts)) return '';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(ts));
  const p = {};
  parts.forEach((x) => {
    p[x.type] = x.value;
  });
  if (!p.day) return '';
  return `${p.day}-${p.month}-${p.year} ${p.hour}:${p.minute} IST`;
}

export function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

// Folders with the most recently bowled ball first, showing that time. A folder's own date
// says when it last changed, not when it was played. Folders without any ball go after the
// played ones. Listings with nothing to go on (ball folders, service offline) stay as they are.
export function sortByLastPlayed(items, path, lastPlayed) {
  const playedAt = (item) => (item.isDir ? lastPlayed[path + item.href] : undefined);
  if (!items.some(playedAt)) return items;
  return items
    .map((item) => {
      const played = playedAt(item);
      return played ? { ...item, played, date: `Played ${formatIST(played * 1000)}` } : item;
    })
    .sort((a, b) => b.isDir - a.isDir || (b.played ?? 0) - (a.played ?? 0));
}

export function parseDirectoryListing(html) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  const links = doc.querySelectorAll('a');
  const items = [];

  links.forEach((a) => {
    let href = a.getAttribute('href');
    let name = a.textContent.trim();

    if (!href || href === '../' || href === '.' || href === '..' || name === '..') return;
    if (href.startsWith('?') || href.startsWith('#')) return;

    const isDir = href.endsWith('/');
    name = decodeURIComponent(name).replace(/\/$/, '');

    // In an Apache/nginx autoindex, the modified date and size sit in the text
    // node that follows the link, e.g. "   24-Nov-2026 07:59       -"
    const trailing = a.nextSibling ? a.nextSibling.textContent : '';

    let date = '';
    let ts = NaN;
    const dateMatch = trailing.match(/(\d{1,2}-[A-Za-z]{3}-\d{4})\s+(\d{1,2}:\d{2}(?::\d{2})?)/);
    if (dateMatch) {
      ts = parseListingDate(dateMatch[1], dateMatch[2]);
      date = formatIST(ts) || `${dateMatch[1]} ${dateMatch[2]}`;
    }

    let size = '';
    const sizeMatch = trailing.trim().match(/([\d.]+[KMGT]?)\s*$/i);
    if (sizeMatch) size = sizeMatch[1];

    items.push({ name, href: decodeURIComponent(href), isDir, size, date, ts });
  });

  items.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    // Numbered folders (ball 1, 2, 3 …) keep their natural numeric order.
    const an = Number(a.name);
    const bn = Number(b.name);
    if (a.name !== '' && b.name !== '' && !isNaN(an) && !isNaN(bn)) return an - bn;
    // Otherwise (sessions, bookings) show newest first when both have a timestamp.
    if (!isNaN(a.ts) && !isNaN(b.ts) && a.ts !== b.ts) return b.ts - a.ts;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });

  return items;
}
