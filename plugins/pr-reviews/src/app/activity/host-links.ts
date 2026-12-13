// Points every relative link bb draws inside an element at the PR's own page, as a ref callback:
// `<span ref={hostLinks(pageUrl)}>`. GitLab writes the links in its own lines relative to its root
// ("Compare with previous version" links `/group/project/-/merge_requests/5/diffs?…`) or to the
// page (`#note_1`), which in bb's webview would resolve against bb's origin and go nowhere.
//
// why the drawn links, not the Markdown: only bb's parser knows which text is a link, as with
// images (page/direct-images.ts). The text stays as GitLab sent it, and images are left alone.
// Only a link that names no scheme and no host of its own is resolved, by the URL parser itself,
// and only a result on the PR page's own https origin is kept: a link that names somewhere else,
// one the parser reads as another host (`\\host`, ` //host`), and one it can't read stay as they
// are. A refresh can add links or set an `href` back, so it watches for both.

export function hostLinks(pageUrl: string): (element: HTMLElement) => () => void {
  const page = new URL(pageUrl);
  return (element) => {
    const repoint = () => element.querySelectorAll("a[href]").forEach((link) => repointLink(link, page));
    repoint();
    const observer = new MutationObserver(repoint);
    observer.observe(element, { childList: true, subtree: true, attributeFilter: ["href"] });
    return () => observer.disconnect();
  };
}

// A scheme (`https:`, `mailto:`) or a network path (`//host/…`): the link already names where it goes.
const NAMES_ITS_PLACE = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i;

// Leaving a resolved link alone is what ends the loop: setting `href` notifies the observer once more.
function repointLink(link: Element, page: URL) {
  const href = link.getAttribute("href")!;
  if (NAMES_ITS_PLACE.test(href)) return;
  const resolved = URL.parse(href, page);
  if (resolved === null || resolved.protocol !== "https:" || resolved.origin !== page.origin) return;
  link.setAttribute("href", resolved.href);
}
