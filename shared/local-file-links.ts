/** Resolve a markdown link to a local Windows file without accepting UNC or device paths. */
export function parseLocalFileLink(value: string) {
  try {
    let pathname: string;
    if (/^file:\/\/\//i.test(value)) {
      const url = new URL(value);
      if (url.host || url.search || url.hash) return;
      pathname = decodeURIComponent(url.pathname);
      if (pathname.includes("\\")) return;
    } else {
      pathname = decodeURIComponent(value).replaceAll("\\", "/");
    }
    const match = /^\/?([a-z]:)\/(.+)$/i.exec(pathname);
    if (!match) return;
    const [, drive, tail] = match;
    const parts = tail.split("/");
    if (parts.some(part => !part || part === "." || part === ".." ||
      /[\u0000-\u001f<>:"|?*]|[. ]$/u.test(part))) return;
    return {
      path: `${drive}/${tail}`,
      href: `file:///${drive}/${parts.map(encodeURIComponent).join("/")}`,
    };
  } catch {
    return;
  }
}
