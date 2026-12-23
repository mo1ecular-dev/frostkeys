const MAX_LINK = 2000;

/** Schemes that can run code, open local or network files, or have a history of being abused that way. */
const BLOCKED_SCHEMES = new Set([
  'javascript', 'data', 'file', 'vbscript', 'jscript', 'livescript', 'blob', 'filesystem', 'about', 'view-source',
  'chrome', 'chrome-extension', 'edge', 'devtools', 'res', 'resource', 'jar', 'mk', 'its', 'ms-its', 'mhtml', 'hcp', 'help',
  'shell', 'cmd', 'powershell', 'wscript', 'cscript', 'mshta', 'hta', 'wsh', 'ldap', 'ldaps', 'smb', 'nfs', 'telnet', 'rlogin', 'tn3270', 'ssh', 'sftp',
  'ms-msdt', 'ms-search', 'search', 'search-ms', 'ms-officecmd', 'ms-appinstaller', 'ms-cxh', 'ms-cxh-full', 'ms-quick-assist', 'ms-rdx-document',
  'ms-word', 'ms-excel', 'ms-powerpoint', 'ms-access', 'ms-visio', 'ms-publisher', 'ms-project', 'ms-infopath', 'ms-spd', 'ms-outlook',
  'onenote', 'onenote-cmd', 'ms-diagcab', 'ms-windows-search', 'ms-browser-extension', 'ms-perception-simulation', 'ms-virtualtouchpad',
  'afp', 'dav', 'davs', 'webdav', 'webdavs', 'itms-services', 'intent',
]);
/** Endings of files that also look like web addresses, such as notepad.exe. */
const FILE_ENDING = /\.(exe|bat|cmd|lnk|msi|ps1|vbs|jar|dll|url|txt|ahk|rec|frostkey|json)$/i;
const HOST = /^(localhost|\d{1,3}(\.\d{1,3}){3}|[\p{L}\p{N}_-]+(\.[\p{L}\p{N}_-]+)+)\.?(:\d{1,5})?$/u;

export interface Link {
  url: string;
  /** Short name to show when the person did not give one. */
  label: string;
}

/** Checks a link and returns it ready to open. Throws a readable error for anything unsafe or unclear. */
export function cleanLink(input: string): Link {
  const text = input.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, '').trim();
  if (!text) throw new Error('Enter a link.');
  if (text.length > MAX_LINK) throw new Error('That link is too long.');
  if (/^([a-z]:[\\/]|\\\\|\/)/i.test(text)) throw new Error('That is a file, not a link. Add it with "Choose a file" instead.');

  const host = text.split(/[/?#]/, 1)[0]!;
  if (HOST.test(host)) {
    if (host === text && FILE_ENDING.test(host)) throw new Error('That is a file name, not a link.');
    // Addresses on the own network rarely have a certificate.
    return webLink(`${/^(localhost|[\d.]+)(:|$)/i.test(host) ? 'http' : 'https'}://${text}`);
  }
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(text)?.[1]?.toLowerCase();
  if (!scheme) throw new Error('That does not look like a link. Try something like youtube.com or steam://rungameid/730.');
  if (BLOCKED_SCHEMES.has(scheme) || scheme.startsWith('vnd.')) throw new Error(`Links that start with "${scheme}:" can be unsafe, so Frostkey doesn't open them.`);
  if (scheme === 'http' || scheme === 'https') return webLink(text);

  const rest = text.slice(scheme.length + 1);
  if (!/[^/\s]/.test(rest)) throw new Error('That link is not complete.');
  // The program that handles the link receives it on its command line, where these could end the quoted part.
  const url = `${scheme}:${rest.replace(/[\s"'<>`{}|\\^]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)}`;
  return { url, label: scheme.charAt(0).toUpperCase() + scheme.slice(1) };
}

function webLink(text: string): Link {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error('That does not look like a complete web address.');
  }
  if (!url.hostname) throw new Error('That does not look like a complete web address.');
  return { url: url.href, label: url.hostname.replace(/^www\./, '') };
}
