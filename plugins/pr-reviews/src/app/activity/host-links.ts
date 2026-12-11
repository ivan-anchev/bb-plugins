// Points every relative link bb draws inside an element at the PR's host, as a ref callback:
// `<span ref={hostLinks(origin)}>`. GitLab writes the links in its own lines relative to its root
// ("Compare with previous version" links `/group/project/-/merge_requests/5/diffs?…`), which in
// bb's webview would resolve against bb's origin and go nowhere.
//
// why the drawn links, not the Markdown: only bb's parser knows which text is a link, as with
// images (page/direct-images.ts). The text stays as GitLab sent it; absolute links are left as they
// are, a protocol-relative one (`//host/…`) included, and images are left alone. A refresh can add
// links or set an `href` back, so it watches for both.

export function hostLinks(origin: string): (element: HTMLElement) => () => void {
  return (element) => {
    const repoint = () => element.querySelectorAll("a[href]").forEach((link) => repointLink(link, origin));
    repoint();
    const observer = new MutationObserver(repoint);
    observer.observe(element, { childList: true, subtree: true, attributeFilter: ["href"] });
    return () => observer.disconnect();
  };
}

// A scheme (`https:`, `mailto:`) or a protocol-relative `//`: the link already names where it goes.
const NAMES_ITS_HOST = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i;

// Leaving a resolved link alone is what ends the loop: setting `href` notifies the observer once more.
function repointLink(link: Element, origin: string) {
  const href = link.getAttribute("href")!;
  if (!NAMES_ITS_HOST.test(href)) link.setAttribute("href", new URL(href, origin).href);
}
